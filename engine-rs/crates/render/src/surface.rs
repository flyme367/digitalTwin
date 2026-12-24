//! Shared Bevy surface state, 2D drag/resize/marquee controller, and 3D orbit/raycast interaction machine.

use std::collections::{BTreeMap, VecDeque};

use rustc_hash::FxHashMap;

use crate::key_ref::{OptStrPairRef, StrPairRef};
use bevy::{
    platform::collections::{HashMap, HashSet, hash_map::EntryRef},
    prelude::{EulerRot, Mat4, Quat, Vec3},
};
use digitaltwin_charts::Chart;
use digitaltwin_controls::Control;
use digitaltwin_kits::{KitKind, KitVisual};
use digitaltwin_media::{Media, MediaRuntime};
use digitaltwin_protocol::{CanvasEvent, LayerMove, TelemetryWarningCode};
use digitaltwin_scene::{
    ActiveRole, ArtboardTransform, AvatarRigState, BoardLayerStack, BoardTransition,
    CameraInputSnapshot, CameraPose, CameraProjectionParams, CameraSolverEvent, CameraSolverState,
    CameraViewPreset, CanvasDocument, CarouselAnimation, DisplayMode, ENU_ORIGIN_WARN_DISTANCE_M,
    FlyToEasing, GizmoHandle, GizmoMode, GizmoSpace, LayerNode, Rect2D, RenderMode, ResizeHandle,
    SceneView, TwinAoMode, TwinCameraDef, TwinCameraKind, TwinCameraPresetView, TwinLight3dMode,
    TwinMaterialDef, TwinMaterialKind, TwinNodeExt, TwinNodeKind, TwinNodePayload,
    TwinPrimitiveShape, TwinPropValue, TwinSceneNode, ZoomMode, board_rect_to_world,
    compute_artboard_viewport, hit_test_2d_layers, hit_test_resize_handle,
    hit_test_whaletwin_drag_bar, inspect_twin_gis_guards, layer_rect_on_board,
    local_origin_distance_m, match_fast3d_snapshot_index_for_preset, ray_aabb_intersect,
    ray_plane_y_intersect, resolve_active_camera, resolve_active_light3d_snapshot,
    resolve_editor_camera_world_pose_with_live, resolve_projection_params, rotate_point_around,
    solve_snap_move_ex, solve_snap_resize_ex, unproject_viewport_ray,
};
use digitaltwin_scripting::AnimationControlAction;
use digitaltwin_widgets::{
    EditorOverlayState, Hud3DAction, Hud3DLayout, Hud3DState, WidgetClickFeedback,
    artboard::{find_embedded_twin, hydrate_scene3d_kits_into_doc},
};
use egui::{Pos2, Rect, TextureHandle, TextureId, pos2, vec2};

use crate::{
    asset_hub::{
        BUILTIN_VEHICLE_POPUP_BG_ALIAS, BUILTIN_VEHICLE_POPUP_BG_URI,
        BUILTIN_VEHICLE_POPUP_ICON_ALIAS, BUILTIN_VEHICLE_POPUP_ICON_URI,
    },
    gizmo::{
        GizmoFrame, ROTATE_SNAP_STEP_DEG, SCALE_SNAP_STEP, TRANSLATE_SNAP_STEP, closest_axis_param,
        hit_test_gizmo, normalize_angle_deg, ray_plane_intersect, snap_step,
    },
    plotting::{
        markers::{
            deduplicate_marker_keys, resolve_effective_marker_items, resolve_marker_config,
            resolve_marker_item_local_pos,
        },
        triggers::{OverlayMarkerHitCandidate, nearest_marker, resolve_node_world_anchor},
    },
    registry::{NodeWorldBounds, TerrainHeightfieldCollider},
};

/// Refines an intersected model's bounds using its loaded geometry.
pub type InteractionMeshPicker<'a> = dyn Fn(&str, [f32; 3], [f32; 3], f32) -> Option<f32> + 'a;

struct ResolvedMarkerTarget {
    embedded_layer_id: Option<String>,
    node_id: String,
    item_key: String,
    state_id: String,
    simultaneous_select: bool,
    world_pos: Vec3,
}

fn is_outline_map_layer(layer: &LayerNode) -> bool {
    layer.category == digitaltwin_scene::WidgetCategory::Map
        && layer.preset_id.as_deref().is_some_and(|p| {
            matches!(
                p,
                "map-china"
                    | "map-world"
                    | "map-world-1"
                    | "map-world-2"
                    | "map-usa"
                    | "map-custom"
            )
        })
}

fn pointer_dragged(start: [f32; 2], x: f32, y: f32) -> bool {
    const DRAG_DISTANCE_PX: f32 = 5.0;
    (start[0] - x).powi(2) + (start[1] - y).powi(2) > DRAG_DISTANCE_PX.powi(2)
}

fn hit_test_editor_2d_layers(
    layers: &[LayerNode],
    point_board_px: [f32; 2],
    board_w_px: f32,
    board_h_px: f32,
) -> Option<usize> {
    if point_board_px[0] < 0.0
        || point_board_px[1] < 0.0
        || point_board_px[0] > board_w_px
        || point_board_px[1] > board_h_px
    {
        return None;
    }
    for (index, layer) in layers.iter().enumerate().rev() {
        if digitaltwin_scene::is_layer_effectively_hidden(layer, layers)
            || layer.locked
            || layer.widget_config.mouse_through
        {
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

fn topmost_ancestor_id(layers: &[LayerNode], start_id: &str) -> String {
    let mut current = start_id;
    let mut visited = HashSet::new();
    visited.insert(current);
    while let Some(layer) = layers.iter().find(|l| l.id == current) {
        let Some(parent_id) = layer.parent_id.as_deref() else {
            break;
        };
        if !visited.insert(parent_id) || !layers.iter().any(|l| l.id == parent_id) {
            break;
        }
        current = parent_id;
    }
    current.to_owned()
}

fn collect_descendant_ids(layers: &[LayerNode], root_id: &str) -> Vec<String> {
    let mut visited = HashSet::new();
    visited.insert(root_id);
    let mut queue = VecDeque::new();
    queue.push_back(root_id);
    let mut descendants = Vec::new();
    while let Some(parent_id) = queue.pop_front() {
        for layer in layers {
            if layer.parent_id.as_deref() == Some(parent_id) && visited.insert(layer.id.as_str()) {
                descendants.push(layer.id.clone());
                queue.push_back(layer.id.as_str());
            }
        }
    }
    descendants
}

fn has_parent_hierarchy(layers: &[LayerNode], layer: &LayerNode) -> bool {
    layer.parent_id.is_some()
        || layers
            .iter()
            .any(|other| other.parent_id.as_deref() == Some(layer.id.as_str()))
}

fn is_legacy_flat_group(layers: &[LayerNode], group_id: &str) -> bool {
    !layers
        .iter()
        .any(|l| l.group_id.as_deref() == Some(group_id) && l.parent_id.is_some())
}

/// Tracks keyboard state and browser pointer lock pushed from JS hosts.
#[derive(Debug, Clone, Default)]
pub struct InputKeyState {
    /// Currently held DOM `KeyboardEvent.code` keys.
    pub pressed: HashSet<String>,
    /// Keys pressed since the previous frame tick.
    pub just_pressed: HashSet<String>,
    /// Current browser pointer-lock state.
    pub pointer_locked: bool,
}

/// Tracks active embedded 3D sub-viewport selection and hover in `SceneView::Board`.
#[derive(Debug, Clone, Default)]
pub struct EmbeddedInteractionState {
    /// Embedded `3d-whaletwin*` wrapper layer ID currently targeted.
    pub active_layer_id: Option<String>,
    /// Primary selected node or sub-layer ID inside the embedded 3D scene.
    pub selected_node_id: Option<String>,
    /// All currently selected node IDs inside the embedded 3D scene (supports non-exclusive multi-select).
    pub selected_node_ids: Vec<String>,
    /// Selected 3D Tiles monomer ID inside the embedded 3D scene.
    pub selected_monomer_id: Option<String>,
    /// Hovered node or sub-layer ID inside the embedded 3D scene.
    pub hovered_node_id: Option<String>,
    /// Hovered 3D Tiles monomer ID inside the embedded 3D scene.
    pub hovered_monomer_id: Option<String>,
}

/// Active camera fly-to transition targeting a preset viewpoint.
#[derive(Debug, Clone)]
pub struct CameraFlyToState {
    /// Target camera ID.
    pub camera_id: String,
    /// Target preset ID.
    pub preset_id: String,
    /// Optional embedded `3d-whaletwin*` layer ID when flying inside `SceneView::Board`.
    pub embedded_layer_id: Option<String>,
    /// Starting camera pose.
    pub start_pose: CameraPose,
    /// Destination camera pose.
    pub target_pose: CameraPose,
    /// Total transition duration in seconds.
    pub duration_sec: f32,
    /// Elapsed transition time in seconds.
    pub elapsed_sec: f32,
}

#[derive(Debug, Clone)]
enum OrbitClickAction {
    AltOrbit,
    None,
    ClearSelection,
    Select { id: String, toggle: bool },
    SelectV2 { id: String, toggle: bool },
}

#[derive(Debug, Clone)]
enum Gesture {
    MediaPan {
        layer_id: String,
        start_pointer: [f32; 2],
        start_pan: [f32; 2],
    },
    Map2dPan {
        layer_id: String,
        start_pointer: [f32; 2],
        last_pointer: [f32; 2],
        dragged: bool,
    },
    PanCanvas {
        start_pointer: [f32; 2],
        start_pan: [f32; 2],
    },
    EmbeddedOrbit3D {
        layer_id: String,
        sub_rect: [f32; 4],
        last_pointer: [f32; 2],
        moved: bool,
    },
    EmbeddedPan3D {
        layer_id: String,
        sub_rect: [f32; 4],
        last_pointer: [f32; 2],
        moved: bool,
        button: u8,
    },
    Move2D {
        start_pointer: [f32; 2],
        moved: bool,
        locked_axis: Option<digitaltwin_scene::SnapAxis>,
        primary_id: String,
        items: Vec<(String, Rect2D, f32, f32)>,
    },
    Resize2D {
        id: String,
        handle: ResizeHandle,
        start_pointer: [f32; 2],
        start_rect: Rect2D,
        orig_y: f32,
        orig_size_y: f32,
        moved: bool,
    },
    Marquee2D {
        start: [f32; 2],
        current: [f32; 2],
    },
    Orbit3D {
        start_pointer: [f32; 2],
        last_pointer: [f32; 2],
        moved: bool,
        click_action: OrbitClickAction,
        start_pos: [f32; 3],
        start_target: [f32; 3],
    },
    Pan3D {
        last_pointer: [f32; 2],
        moved: bool,
        button: u8,
    },
    Gizmo3D {
        id: String,
        mode: GizmoMode,
        handle: GizmoHandle,
        frame: GizmoFrame,
        start_pointer: [f32; 2],
        start_center: [f32; 3],
        start_bounds: ([f32; 3], [f32; 3]),
        start_node_world_pos: [f32; 3],
        start_size: [f32; 3],
        start_rot_xyz: [f32; 3],
        start_node_scale: [f32; 3],
        has_paired_node: bool,
        parent_mirrored: bool,
        start_axis_t: f32,
        start_plane_hit: Vec3,
        start_angle_rad: f32,
        ring_tangent_2d: [f32; 2],
        use_screen_tangent: bool,
        moved: bool,
    },
}

struct GizmoTargetSnapshot {
    center: [f32; 3],
    node_world_pos: [f32; 3],
    size: [f32; 3],
    rot_xyz: [f32; 3],
    node_scale: [f32; 3],
    has_paired_node: bool,
    parent_mirrored: bool,
}

/// Active 3D magnetic object/ground snap alignment guide emitted while dragging a 3D gizmo.
#[derive(Debug, Clone, PartialEq)]
pub struct Gizmo3DSnapGuide {
    /// World-space start endpoint of the magnetic alignment guide line.
    pub start_world: [f32; 3],
    /// World-space end endpoint of the magnetic alignment guide line.
    pub end_world: [f32; 3],
    /// Aligned axis (`0 = X`, `1 = Y`, `2 = Z`).
    pub axis: u8,
    /// `true` for Y = 0 ground contact snap, `false` for neighbor object alignment.
    pub is_ground: bool,
    /// Short label describing the snap match (`"贴地"`, `"中心对齐"`, `"贴合"`, `"边缘对齐"`).
    pub label: String,
}

/// Screen-space hit target for a floating 3D-bound popup's top-right `×` close button.
#[derive(Debug, Clone, PartialEq)]
pub struct PopupCloseHitRect {
    /// Scope key (`"scene:<id>"` or `"board:<board_id>:<layer_id>"`).
    pub scope_key: String,
    /// Target 3D scene node ID owning the popup.
    pub node_id: String,
    /// Optional marker item key (`None` for node-level popups).
    pub item_key: Option<String>,
    /// Logical viewport hit rect `[min_x, min_y, max_x, max_y]`.
    pub rect: [f32; 4],
}

/// The last visible placement of a dynamic marker label, including decluttering offsets.
pub(crate) struct MarkerLabelHit {
    pub layer_id: String,
    pub node_id: String,
    pub item_key: String,
    pub rect: Rect,
}

/// Billboard geometry from the last rendered scene. Coordinates in `candidates`
/// are relative to the embedded viewport, while covering panels are canvas-relative.
pub(crate) struct MarkerBillboards {
    pub layer_id: String,
    pub viewport: Rect,
    pub panels: Vec<Rect>,
    pub candidates: Vec<OverlayMarkerHitCandidate>,
}

/// Complete mutable state for one Bevy `TwinCanvas` instance.
pub struct TwinSurfaceState {
    /// Active Shanhaibi document.
    pub doc: CanvasDocument,
    /// Decoded `DTCH` charts keyed by layer ID.
    pub charts: FxHashMap<String, Chart>,
    /// Decoded `DTCT` controls keyed by layer ID.
    pub controls: FxHashMap<String, Control>,
    /// Decoded `DTMD` media snapshots keyed by layer ID.
    pub media: FxHashMap<String, Media>,
    /// Decoded `DTKT` kit snapshots keyed by layer ID.
    pub kits: FxHashMap<String, KitVisual>,
    /// Live media runtime pushes keyed by layer ID.
    pub media_runtimes: FxHashMap<String, MediaRuntime>,
    /// Per-layer media view state (image animation replay tracking).
    pub media_views: FxHashMap<String, digitaltwin_media::paint::MediaViewState>,
    /// Shared pure-Rust 2D GIS & outline map runtime.
    #[cfg(feature = "map2d")]
    pub map2d: digitaltwin_map2d::Map2dRuntime,
    /// Optional 2D map layer ID currently open in interactive 鲸地图 edit mode.
    pub map2d_editing_layer_id: Option<String>,
    /// Newly arrived RGBA images queued for `egui::Context::load_texture`.
    pub pending_images: HashMap<String, (u32, u32, Vec<u8>)>,
    /// Active egui texture IDs and dimensions (`EguiUserTextures` shared or managed).
    pub textures: FxHashMap<String, (TextureId, [f32; 2])>,
    /// Managed `egui::TextureHandle` instances kept alive for translucent/builtin textures.
    pub owned_egui_textures: HashMap<String, TextureHandle>,
    /// Retained pixel sources for `Managed` egui textures so the secondary WebGPU foreboard
    /// `EguiContext` mirrors translucent PNGs/SVGs/icons without dropping them when blur is active.
    pub managed_egui_sources:
        HashMap<String, (std::sync::Arc<egui::ColorImage>, egui::TextureOptions)>,
    /// Managed `egui::TextureHandle` instances mirrored onto the secondary foreboard `EguiContext`
    /// while WebGPU foreground backdrop blur is active (cleared when blur deactivates).
    pub fore_owned_egui_textures: HashMap<String, TextureHandle>,
    /// Persistent chart interaction state keyed by layer ID.
    pub chart_interactions: FxHashMap<String, digitaltwin_charts::paint::ChartInteraction>,
    /// Current editor overlays (hover, snap guides, marquee, HUD).
    pub overlay: EditorOverlayState,
    /// Latest pointer coordinates in logical viewport pixels.
    pub pointer_pos: Option<[f32; 2]>,
    /// Pointer position at which `chart_interactions` was last synced by `overlay2d`.
    pub chart_hit_synced_pos: Option<[f32; 2]>,
    /// Whether a click occurred this frame (consumed by 2D runtime widgets/charts).
    pub clicked_this_frame: bool,
    /// Whether the primary (left) pointer button is currently held down.
    pub primary_pointer_down: bool,
    /// Whether a non-drag double-click occurred on a 2D map this frame.
    pub map2d_double_clicked_this_frame: bool,
    /// Exact pointer release coordinates for a 2D map click so a rapid `pointer_move` before the
    /// next frame never hijacks the click target (mirroring `marker_click_pos` for 3D markers).
    pub map2d_click_pos: Option<[f32; 2]>,
    /// Previous non-drag click `(layer_id, [x, y], time_ms)` for 2D map double-click detection.
    map2d_last_click: Option<(String, [f32; 2], f64)>,
    /// Pending Editor-mode outline map click `(layer_id, was_already_selected, hit_back_button)`
    /// resolved on `pointer_up` when the gesture did not drag-move the widget.
    editor_outline_map_click: Option<(String, bool, bool)>,
    /// Current logical viewport dimensions `[width, height]`.
    pub viewport_size: [f32; 2],
    /// Latest computed artboard transform.
    pub last_transform: ArtboardTransform,
    /// Queued events ready to flush to JS.
    pub outgoing_events: Vec<CanvasEvent>,
    /// Monotonic revision bumped whenever 3D entities need re-sync.
    pub scene_revision: u64,
    /// Whether the 2D egui pass must redraw.
    pub dirty_draw: bool,
    /// Start timestamp in milliseconds.
    pub started_at_ms: f64,
    /// Previous tick timestamp in milliseconds.
    pub last_tick_ms: f64,
    /// Rolling FPS accumulator.
    pub fps_frames: u32,
    /// Timestamp when the current FPS window began.
    pub fps_window_start_ms: f64,
    /// Last measured FPS.
    pub current_fps: f32,
    /// Last telemetry emit timestamp in milliseconds.
    pub last_telemetry_ms: f64,
    /// Active 3D transform gizmo tool mode (`Orbit`, `Translate`, `Rotate`, `Scale`).
    pub gizmo_mode: GizmoMode,
    /// Active 3D transform gizmo coordinate frame (`Global` or `Local`).
    pub gizmo_space: GizmoSpace,
    /// Whether 3D gizmo transform snapping is enabled.
    pub gizmo_snap: bool,
    /// Whether 2D board smart alignment guides and snapping are visible/enabled.
    pub guides_visible: bool,
    /// User-defined vertical ruler guide positions in board design pixels.
    pub custom_guides_v: Vec<f32>,
    /// User-defined horizontal ruler guide positions in board design pixels.
    pub custom_guides_h: Vec<f32>,
    /// Currently hovered 3D gizmo handle.
    pub hovered_gizmo: Option<GizmoHandle>,
    /// Currently hovered `bevy_egui` 3D HUD control.
    pub hovered_hud: Option<Hud3DAction>,
    /// Currently dragged 3D gizmo handle.
    pub active_gizmo: Option<GizmoHandle>,
    /// Axis index and start/current radial angles (radians) during an active 3D rotation drag.
    pub active_rotate_sweep: Option<(usize, f32, f32)>,
    /// Active axis direction vector in world space for infinite guide line feedback.
    pub active_axis_dir: Option<Vec3>,
    /// Active 3D magnetic object/edge/center/ground alignment guide lines during Translate snap.
    pub active_gizmo_snap_guides: Vec<Gizmo3DSnapGuide>,
    /// Keyboard and pointer-lock state pushed from JS hosts.
    pub input_keys: InputKeyState,
    /// Embedded 3D sub-viewport selection and hover state in `SceneView::Board`.
    pub embedded: EmbeddedInteractionState,
    /// Resolved world-space AABBs synced from `NodeVisualRegistry` for 3D picking.
    pub node_world_bounds: HashMap<String, NodeWorldBounds>,
    /// Synced heightfield colliders for exact 3D ray-vs-terrain picking and brush draping.
    pub terrain_colliders: Vec<TerrainHeightfieldCollider>,
    /// Last synced terrain collider revision from `NodeVisualRegistry` (zero-copy when unchanged).
    pub terrain_collider_revision: u64,
    /// Newly registered binary assets (`key -> (mime, bytes)`) queued for GPU/scene loading.
    pub pending_binary_assets: HashMap<String, (String, Vec<u8>)>,
    /// Last synced [`crate::asset_hub::BinaryAssetHub`] decode revision.
    pub synced_asset_decode_revision: u64,
    /// Last synced pending binary asset queue count (kept separate from `asset_decode_summary`).
    pub synced_pending_binary_count: u32,
    /// Last synced pure [`crate::asset_hub::AssetDecodeSummary`] from [`crate::asset_hub::BinaryAssetHub`].
    pub asset_decode_summary: crate::asset_hub::AssetDecodeSummary,
    /// Last synced per-key decode states from [`crate::asset_hub::BinaryAssetHub`].
    pub asset_decode_states: HashMap<String, crate::asset_hub::AssetDecodeState>,
    /// Active camera fly-to transition, if any.
    pub fly_to: Option<CameraFlyToState>,
    /// Active camera ID override set via `set_active_camera`.
    pub active_camera_id: Option<String>,
    /// Multi-camera kinematics & projection solver for standalone `SceneView::Scene`.
    pub camera_solver: CameraSolverState,
    /// Independent camera solvers for embedded `3d-whaletwin*` layers in `SceneView::Board`.
    pub embedded_solvers: HashMap<String, CameraSolverState>,
    /// Stationary left (`button == 0`) / right (`button == 2`) FX triggers queued for `FxInteractionSignals`.
    pub pending_fx_clicks: Vec<(u8, Option<String>)>,
    /// Active GIS vector 2D labels synced from [`crate::gis::GisVectorLabelRegistry`] for overlay painting.
    pub gis_vector_labels: Vec<crate::gis::GisVectorLabelEntry>,
    /// Last synchronized [`crate::gis::GisVectorLabelRegistry::slot_revision`] for this surface's slot.
    pub gis_vector_labels_revision: u64,
    /// Currently selected marker item keys per marker cluster `node_id`.
    pub selected_markers: HashMap<String, Vec<String>>,
    /// Monotonic revision incremented when `selected_markers` changes from JS or 2D overlays.
    pub selected_markers_revision: u64,
    /// Currently hovered `(node_id, item_key)` 3D marker item reported by 2D pointer triggers.
    pub hovered_marker: Option<(String, String)>,
    /// Runtime selected node ID in standalone `SceneView::Scene` (most recently selected).
    pub scene_selected_node_id: Option<String>,
    /// All active runtime selected node IDs in standalone `SceneView::Scene`
    /// (supports multi-select when `child-selection-exclusive` is `false`).
    pub scene_selected_node_ids: Vec<String>,
    /// Runtime selected monomer ID in standalone `SceneView::Scene`.
    pub scene_selected_monomer_id: Option<String>,
    /// Runtime hovered node ID in standalone `SceneView::Scene`.
    pub scene_hovered_node_id: Option<String>,
    /// Runtime hovered monomer ID in standalone `SceneView::Scene`.
    pub scene_hovered_monomer_id: Option<String>,
    /// Active interactive 3D map legend filter `(map_root_id, bucket_idx)`.
    pub map3d_legend_bucket: Option<(String, usize)>,
    /// Floating 3D-bound popups explicitly closed by clicking their `×` button
    /// (keyed by `scope|node_id|item_key`). Reopened when the target node is clicked again.
    pub dismissed_popups: HashSet<String>,
    /// Live animated world-space origins for 3D nodes driven by `PathAnimationRunner` / FX.
    pub live_node_positions: HashMap<String, [f32; 3]>,
    /// Last synced `NodeVisualRegistry::bounds_revision(slot)` to skip no-op snapshots.
    pub node_world_bounds_revision: u64,
    /// Last synced `NodeVisualRegistry::live_poses_revision(slot)` to skip no-op snapshots.
    pub live_poses_revision: u64,
    /// Front-to-back ordered hit rects for currently visible floating popup `×` close buttons.
    pub popup_close_hit_rects: Vec<PopupCloseHitRect>,
    pub(crate) marker_label_hits: Vec<MarkerLabelHit>,
    pub(crate) marker_billboards: Option<MarkerBillboards>,
    /// Captured at release so a mouse move before the next render cannot redirect a marker click.
    pub(crate) marker_click_pos: Option<[f32; 2]>,
    armed_popup_close: Option<(String, String, Option<String>, [f32; 2])>,
    /// Whether Light-3D fallback mode is currently active on this surface slot.
    pub light3d_active: bool,
    /// Optional real client GPU score (`0..=100`) pushed from `gpuCapabilities.ts` (`DEF-TWIN-20`).
    pub gpu_score_override: Option<u32>,
    live_transform_targets: HashMap<String, crate::registry::NodeTransformTarget>,
    runtime_node_states: HashMap<(String, String), String>,
    tween_active_until_ms: f64,
    live_node_patch_seq: u64,
    live_node_patch_records: Vec<LiveNodePatchRecord>,
    live_node_patch_index: HashMap<(Option<String>, String), usize>,
    live_patch_order: Vec<(u64, usize)>,
    twin_node_index_cache: Option<(usize, usize, HashMap<String, usize>)>,
    camera_stepped_this_tick: bool,
    pending_look_delta: [f32; 2],
    last_pointer_pos: Option<[f32; 2]>,
    gesture: Option<Gesture>,
    runtime_hovered_layer: Option<String>,
    runtime_press: Option<(String, [f32; 2])>,
    chart_gesture: Option<ChartGesture>,
    runtime_last_click: Option<(String, [f32; 2], f64)>,
    editor_last_click: Option<(String, [f32; 2], f64)>,
    last_emitted_viewport: Option<(f32, f32, f32, f32, f32, bool)>,
    pending_scene_wheel_commit_sec: Option<f32>,
    pending_embedded_wheel_commit: Option<(String, f32)>,
    /// Reusable formatting scratch buffer for per-frame 3D overlay `scope_key` strings.
    pub(crate) overlay_scope_key_buf: String,
}

/// Maximum recommended 3D draw calls before emitting `DrawCallsExceeded`.
pub const TELEMETRY_MAX_DRAW_CALLS: u32 = 1_000;
/// Maximum recommended 3D vertex count before emitting `VerticesExceeded`.
pub const TELEMETRY_MAX_VERTICES: u32 = 1_000_000;
/// Maximum recommended texture edge length in pixels before emitting `TextureSizeExceeded`.
pub const TELEMETRY_MAX_TEXTURE_PX: u32 = 1_024;
/// Minimum recommended FPS before emitting `LowFps`.
pub const TELEMETRY_MIN_FPS: f32 = 30.0;

/// Field bitmask selecting `position` updates in [`NodeLivePatch`].
pub const NODE_PATCH_POSITION: u32 = 1 << 0;
/// Field bitmask selecting `rotation_deg` updates in [`NodeLivePatch`].
pub const NODE_PATCH_ROTATION_DEG: u32 = 1 << 1;
/// Field bitmask selecting `scale` updates in [`NodeLivePatch`].
pub const NODE_PATCH_SCALE: u32 = 1 << 2;
/// Field bitmask selecting `visible` updates in [`NodeLivePatch`].
pub const NODE_PATCH_VISIBLE: u32 = 1 << 3;
/// Field bitmask selecting `opacity` updates in [`NodeLivePatch`].
pub const NODE_PATCH_OPACITY: u32 = 1 << 4;
/// Packed boolean bit carrying `visible = true` inside compact WASM `flags: &[u32]`.
pub const NODE_PATCH_VISIBLE_VALUE: u32 = 1 << 5;

/// Lightweight incremental mutation payload for a single 3D scene node (`patch_3d_nodes`).
#[derive(Debug, Clone, PartialEq)]
pub struct NodeLivePatch {
    /// Target `TwinSceneNode.id`.
    pub node_id: String,
    /// Bitmask of `NODE_PATCH_*` fields present in this update.
    pub flags: u32,
    /// Updated local translation `[x, y, z]`.
    pub position: [f32; 3],
    /// Updated local Euler rotation in degrees `[rx, ry, rz]`.
    pub rotation_deg: [f32; 3],
    /// Updated local scale `[sx, sy, sz]`.
    pub scale: [f32; 3],
    /// Updated node visibility flag.
    pub visible: bool,
    /// Updated node opacity (`0.0..=1.0`).
    pub opacity: f32,
}

/// Recorded monotonic live patch entry applied via [`TwinSurfaceState::patch_3d_nodes`].
#[derive(Debug, Clone)]
pub struct LiveNodePatchRecord {
    /// Latest monotonic sequence number assigned to this node patch.
    pub seq: u64,
    /// Monotonic sequence number when transform fields (`position`, `rotation_deg`, `scale`) last changed.
    pub transform_seq: u64,
    /// Monotonic sequence number when `visible` last changed.
    pub visible_seq: u64,
    /// Embedded `3d-whaletwin*` layer ID (`None` for standalone `SceneView::Scene`).
    pub embedded_layer_id: Option<String>,
    /// Coalesced latest node patch values.
    pub patch: NodeLivePatch,
}

/// Per-frame GPU, mesh, and texture telemetry sampled from Bevy `MainWorld`.
#[derive(Debug, Clone, Default)]
pub struct FrameTelemetryInput {
    /// Smoothed FPS from Bevy's `FrameTimeDiagnosticsPlugin`, if available.
    pub fps_override: Option<f32>,
    /// Submitted 3D draw calls (visible `Mesh3d` entities) for this slot.
    pub draw_calls: u32,
    /// Summed vertex count across visible meshes in this slot.
    pub vertices: u32,
    /// Maximum texture edge length in pixels across loaded `Image` assets.
    pub max_texture_px: u32,
    /// Estimated GPU/asset memory usage in MiB.
    pub memory_mb: f32,
    /// Classified GPU tier string (e.g. `"discrete (webgpu)"`, `"software (webgl2)"`).
    pub gpu_tier: String,
    /// True when running on a CPU/software rasterizer (e.g. SwiftShader/llvmpipe).
    pub software_rasterizer: bool,
    /// True when Light-3D fallback mode is active for this slot.
    pub light3d_active: bool,
    /// Optional runtime PrePass active override from `PrepassRuntimeState`.
    pub prepass_active_override: Option<bool>,
    /// True when the host is intentionally throttling frame rate (idle `Reactive` or hidden tab),
    /// suppressing false-positive `LowFps` warnings.
    pub idle_throttled: bool,
}

/// Classifies a Bevy `RenderAdapterInfo` into a GPU tier label and software-rasterizer flag.
#[must_use]
pub fn classify_gpu_adapter(
    device_type_debug: &str,
    adapter_name: &str,
    backend_label: &str,
) -> (String, bool) {
    let lower_name = adapter_name.to_ascii_lowercase();
    let is_sw = device_type_debug == "Cpu"
        || [
            "swiftshader",
            "llvmpipe",
            "softpipe",
            "mesa offscreen",
            "microsoft basic render",
        ]
        .iter()
        .any(|needle| lower_name.contains(needle));

    let tier = if is_sw {
        "software"
    } else {
        match device_type_debug {
            "DiscreteGpu" => "discrete",
            "IntegratedGpu" => "integrated",
            "VirtualGpu" => "virtual",
            _ => "unknown",
        }
    };

    let label = if adapter_name.trim().is_empty() {
        format!("{tier} ({backend_label})")
    } else {
        format!("{tier} ({backend_label}: {})", adapter_name.trim())
    };
    (label, is_sw)
}

#[derive(Default)]
struct BoardTelemetryScan {
    max_origin_distance_m: f32,
    mercator_clamped: bool,
    prepass_active: bool,
    high_cost_fx_count: u8,
    light3d_active: bool,
}

impl BoardTelemetryScan {
    fn merge(&mut self, other: Self) {
        self.max_origin_distance_m = self.max_origin_distance_m.max(other.max_origin_distance_m);
        self.mercator_clamped |= other.mercator_clamped;
        self.prepass_active &= other.prepass_active;
        self.high_cost_fx_count = self.high_cost_fx_count.max(other.high_cost_fx_count);
        self.light3d_active |= other.light3d_active;
    }
}

fn scan_board_gis_and_fx(board: &BoardLayerStack, software_rasterizer: bool) -> BoardTelemetryScan {
    let mut scan = BoardTelemetryScan {
        prepass_active: true,
        ..BoardTelemetryScan::default()
    };

    if let Some(twin) = &board.twin_scene_doc {
        let gis = inspect_twin_gis_guards(twin);
        scan.max_origin_distance_m = scan.max_origin_distance_m.max(gis.max_origin_distance_m);
        scan.mercator_clamped |= gis.mercator_clamped;

        let ss = &twin.scene_settings;
        if ss.quality.disable_prepass {
            scan.prepass_active = false;
        }
        let mut fx_count: u8 = 0;
        let pp = &ss.post_process;
        if pp.ssr.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if pp.ao.enabled || pp.ao.mode != TwinAoMode::Off {
            fx_count = fx_count.saturating_add(1);
        }
        if pp.dof.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if pp.bloom.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if pp.motion_blur.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if pp.heat_distortion.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if twin.sky.clouds.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if twin.sky.fog.volumetric_enabled {
            fx_count = fx_count.saturating_add(1);
        }
        if twin.sky.sun.god_rays.enabled || twin.sky.sun.contact_shadows.enabled {
            fx_count = fx_count.saturating_add(1);
        }
        scan.high_cost_fx_count = scan.high_cost_fx_count.max(fx_count);

        match ss.light3d.mode {
            TwinLight3dMode::On => scan.light3d_active = true,
            TwinLight3dMode::AutoByPerformance if software_rasterizer => {
                scan.light3d_active = true;
            }
            _ => {}
        }
    }

    for layer in &board.layers {
        let layer_dist = local_origin_distance_m(layer.center) as f32;
        scan.max_origin_distance_m = scan.max_origin_distance_m.max(layer_dist);
        if let Some(nested_board) = &layer.twin_scene {
            scan.merge(scan_board_gis_and_fx(nested_board, software_rasterizer));
        }
    }
    scan
}

struct ChartGesture {
    layer: String,
    origin: Pos2,
    released: bool,
}

impl TwinSurfaceState {
    /// Creates a new surface state initialized with a decoded document and layer blobs.
    #[must_use]
    pub fn new(
        doc: CanvasDocument,
        charts: FxHashMap<String, Chart>,
        controls: FxHashMap<String, Control>,
        now_ms: f64,
    ) -> Self {
        let viewport_size = [1280.0, 720.0];
        let last_transform = compute_artboard_viewport(
            viewport_size,
            [
                doc.active_board.settings.width_px,
                doc.active_board.settings.height_px,
            ],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        let mut camera_solver = CameraSolverState::new(doc.active_board.camera);
        let mut active_doc = doc;
        camera_solver.sync_with_document(
            active_doc.active_board.twin_scene_doc.as_ref(),
            active_doc.active_board.camera,
            true,
        );
        if active_doc.active_board.view == SceneView::Scene {
            active_doc.active_board.camera = camera_solver.pose;
        }
        let mut embedded_solvers = HashMap::new();
        for board in [&mut active_doc.active_board]
            .into_iter()
            .chain(active_doc.backboard.as_mut())
        {
            for layer in &mut board.layers {
                if let Some(twin) = layer.twin_scene.as_deref_mut() {
                    let mut solver = CameraSolverState::new(twin.camera);
                    solver.sync_with_document(twin.twin_scene_doc.as_ref(), twin.camera, true);
                    twin.camera = solver.pose;
                    embedded_solvers.insert(layer.id.clone(), solver);
                }
            }
        }
        Self {
            doc: active_doc,
            charts,
            controls,
            media: FxHashMap::default(),
            kits: FxHashMap::default(),
            media_runtimes: FxHashMap::default(),
            media_views: FxHashMap::default(),
            #[cfg(feature = "map2d")]
            map2d: digitaltwin_map2d::Map2dRuntime::new(),
            map2d_editing_layer_id: None,
            pending_images: HashMap::new(),
            textures: FxHashMap::default(),
            owned_egui_textures: HashMap::new(),
            managed_egui_sources: HashMap::new(),
            fore_owned_egui_textures: HashMap::new(),
            chart_interactions: FxHashMap::default(),
            overlay: EditorOverlayState::default(),
            pointer_pos: None,
            chart_hit_synced_pos: None,
            clicked_this_frame: false,
            primary_pointer_down: false,
            map2d_double_clicked_this_frame: false,
            map2d_click_pos: None,
            map2d_last_click: None,
            editor_outline_map_click: None,
            viewport_size,
            last_transform,
            outgoing_events: Vec::new(),
            scene_revision: 1,
            dirty_draw: true,
            started_at_ms: now_ms,
            last_tick_ms: now_ms,
            fps_frames: 0,
            fps_window_start_ms: now_ms,
            current_fps: 60.0,
            last_telemetry_ms: now_ms - 500.0,
            gizmo_mode: GizmoMode::Translate,
            gizmo_space: GizmoSpace::Global,
            gizmo_snap: false,
            guides_visible: true,
            custom_guides_v: Vec::new(),
            custom_guides_h: Vec::new(),
            hovered_gizmo: None,
            hovered_hud: None,
            active_gizmo: None,
            active_rotate_sweep: None,
            active_axis_dir: None,
            active_gizmo_snap_guides: Vec::new(),
            input_keys: InputKeyState::default(),
            embedded: EmbeddedInteractionState::default(),
            node_world_bounds: HashMap::new(),
            terrain_colliders: Vec::new(),
            terrain_collider_revision: 0,
            pending_binary_assets: HashMap::new(),
            synced_asset_decode_revision: 0,
            synced_pending_binary_count: 0,
            asset_decode_summary: crate::asset_hub::AssetDecodeSummary::default(),
            asset_decode_states: HashMap::new(),
            fly_to: None,
            active_camera_id: camera_solver.active_camera_id.clone(),
            camera_solver,
            embedded_solvers,
            pending_fx_clicks: Vec::new(),
            gis_vector_labels: Vec::new(),
            gis_vector_labels_revision: 0,
            selected_markers: HashMap::new(),
            selected_markers_revision: 0,
            hovered_marker: None,
            scene_selected_node_id: None,
            scene_selected_node_ids: Vec::new(),
            scene_selected_monomer_id: None,
            scene_hovered_node_id: None,
            scene_hovered_monomer_id: None,
            map3d_legend_bucket: None,
            dismissed_popups: HashSet::new(),
            live_node_positions: HashMap::new(),
            node_world_bounds_revision: 0,
            live_poses_revision: 0,
            popup_close_hit_rects: Vec::new(),
            marker_label_hits: Vec::new(),
            marker_billboards: None,
            marker_click_pos: None,
            armed_popup_close: None,
            light3d_active: false,
            gpu_score_override: None,
            live_transform_targets: HashMap::new(),
            runtime_node_states: HashMap::new(),
            tween_active_until_ms: 0.0,
            live_node_patch_seq: 0,
            live_node_patch_records: Vec::new(),
            live_node_patch_index: HashMap::new(),
            live_patch_order: Vec::new(),
            twin_node_index_cache: None,
            camera_stepped_this_tick: false,
            pending_look_delta: [0.0, 0.0],
            last_pointer_pos: None,
            gesture: None,
            runtime_hovered_layer: None,
            runtime_press: None,
            chart_gesture: None,
            runtime_last_click: None,
            editor_last_click: None,
            last_emitted_viewport: None,
            pending_scene_wheel_commit_sec: None,
            pending_embedded_wheel_commit: None,
            overlay_scope_key_buf: String::with_capacity(64),
        }
    }

    /// Replaces the document, chart blobs, control blobs, media blobs, and kit blobs while preserving active pan/transition when appropriate.
    pub fn update_document(
        &mut self,
        mut doc: CanvasDocument,
        charts: FxHashMap<String, Chart>,
        controls: FxHashMap<String, Control>,
        media: FxHashMap<String, Media>,
        kits: FxHashMap<String, KitVisual>,
    ) {
        let board_switched = doc.mode != self.doc.mode
            || doc.active_board.id != self.doc.active_board.id
            || doc.active_board.view != self.doc.active_board.view;
        if board_switched {
            self.runtime_hovered_layer = None;
            self.runtime_press = None;
            self.chart_gesture = None;
            self.runtime_last_click = None;
            self.editor_last_click = None;
            self.overlay.hovered_id = None;
            self.overlay.hovered_drag_bar_id = None;
            self.embedded = EmbeddedInteractionState::default();
            self.active_gizmo_snap_guides.clear();
            self.scene_selected_node_id = None;
            self.scene_selected_node_ids.clear();
            self.map3d_legend_bucket = None;
            self.dismissed_popups.clear();
            self.live_node_positions.clear();
            self.live_poses_revision = 0;
            self.popup_close_hit_rects.clear();
            self.marker_label_hits.clear();
            self.marker_billboards = None;
            self.marker_click_pos = None;
            self.armed_popup_close = None;
            self.scene_selected_monomer_id = None;
            self.scene_hovered_node_id = None;
            self.scene_hovered_monomer_id = None;
            self.selected_markers.clear();
            self.selected_markers_revision = self.selected_markers_revision.wrapping_add(1);
            self.hovered_marker = None;
            self.pending_fx_clicks.clear();
            self.node_world_bounds.clear();
            self.node_world_bounds_revision = 0;
            self.terrain_colliders.clear();
            self.terrain_collider_revision = 0;
            self.fly_to = None;
            self.active_camera_id = None;
            self.pending_look_delta = [0.0, 0.0];
            self.last_pointer_pos = None;
            self.live_transform_targets.clear();
            self.runtime_node_states.clear();
            self.tween_active_until_ms = 0.0;
            self.camera_solver = CameraSolverState::new(doc.active_board.camera);
            self.embedded_solvers.clear();
            self.pending_scene_wheel_commit_sec = None;
            self.pending_embedded_wheel_commit = None;
        }
        // Preserve active carousel transition if still playing on same mode.
        if !board_switched {
            doc.transition = self.doc.transition.take();
        }
        // Preserve pan offset when staying in editor on the same board.
        if doc.mode == RenderMode::Editor
            && self.doc.mode == RenderMode::Editor
            && doc.active_board.id == self.doc.active_board.id
        {
            doc.pan_offset = self.doc.pan_offset;
        }
        // Preserve active 3D gizmo drag transform across external document refreshes (e.g.
        // async GLB material hydration or React liveTransform updates) so the dragged model,
        // gizmo, and ground-drop guide line never snap back to pre-drag coordinates mid-drag.
        let preserved_gizmo_drag = if !board_switched
            && let Some(Gesture::Gizmo3D {
                ref id,
                moved: true,
                ..
            }) = self.gesture
        {
            let live_layer = self
                .doc
                .active_board
                .layers
                .iter()
                .find(|l| l.id == *id)
                .map(|l| {
                    (
                        l.id.clone(),
                        l.center,
                        l.size,
                        [
                            l.style.rotate_x_deg,
                            l.style.rotation_deg,
                            l.style.rotate_y_deg,
                        ],
                    )
                });
            let live_node = self
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .and_then(|twin_doc| {
                    twin_doc.nodes.iter().find(|n| {
                        n.id == *id
                            || matches!(
                                n.extra_props.get("sourceLayerId"),
                                Some(TwinPropValue::Str(sid)) if sid == id
                            )
                    })
                })
                .map(|n| (n.id.clone(), n.position, n.rotation_deg, n.scale));
            let live_camera = self
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .and_then(|twin_doc| twin_doc.cameras.iter().find(|c| c.id == *id))
                .map(|c| (c.id.clone(), c.pose, c.rotation_deg));
            Some((live_layer, live_node, live_camera))
        } else {
            None
        };
        // Drop runtime/view state for removed media layers.
        self.media_runtimes.retain(|id, _| media.contains_key(id));
        self.media_views.retain(|id, _| media.contains_key(id));
        self.doc = doc;
        if let Some((live_layer, live_node, live_camera)) = preserved_gizmo_drag {
            if let Some((lid, center, size, rot_xyz)) = live_layer
                && let Some(layer) = self
                    .doc
                    .active_board
                    .layers
                    .iter_mut()
                    .find(|l| l.id == lid)
            {
                layer.center = center;
                layer.size = size;
                layer.style.rotate_x_deg = rot_xyz[0];
                layer.style.rotation_deg = rot_xyz[1];
                layer.style.rotate_y_deg = rot_xyz[2];
            }
            if let Some((nid, pos, rot, scale)) = live_node
                && let Some(twin_doc) = self.doc.active_board.twin_scene_doc.as_mut()
                && let Some(node) = twin_doc.nodes.iter_mut().find(|n| n.id == nid)
            {
                node.position = pos;
                node.rotation_deg = rot;
                node.scale = scale;
            }
            if let Some((cid, pose, rot_deg)) = live_camera
                && let Some(twin_doc) = self.doc.active_board.twin_scene_doc.as_mut()
                && let Some(cam) = twin_doc.cameras.iter_mut().find(|c| c.id == cid)
            {
                cam.pose = pose;
                cam.rotation_deg = rot_deg;
            }
        }
        let main_camera_gesture = !board_switched
            && matches!(
                self.gesture,
                Some(Gesture::Orbit3D { .. } | Gesture::Pan3D { .. })
            );
        self.camera_solver.sync_with_document_preserving_gesture(
            self.doc.active_board.twin_scene_doc.as_ref(),
            self.doc.active_board.camera,
            board_switched,
            main_camera_gesture,
        );
        if self.doc.active_board.view == SceneView::Scene {
            self.doc.active_board.camera = self.camera_solver.pose;
        }
        self.active_camera_id = self.camera_solver.active_camera_id.clone();
        for (id, next) in &charts {
            let reset_pizza = next.layout == digitaltwin_charts::ChartLayout::Pizza
                && (board_switched
                    && self
                        .doc
                        .active_board
                        .layers
                        .iter()
                        .any(|layer| layer.id == *id)
                    || self
                        .charts
                        .get(id)
                        .is_none_or(|previous| previous.pizza_rebuild_changed(next)));
            let reset_gauge = next.layout == digitaltwin_charts::ChartLayout::Gauge
                && (board_switched
                    || self.charts.get(id).is_none_or(|previous| {
                        previous.layout != digitaltwin_charts::ChartLayout::Gauge
                    }));
            let leaving_radar = self.charts.get(id).is_some_and(|previous| {
                previous.layout == digitaltwin_charts::ChartLayout::Radar
                    && next.layout != digitaltwin_charts::ChartLayout::Radar
            });
            if reset_pizza
                || reset_gauge
                || leaving_radar
                || matches!(
                    next.layout,
                    digitaltwin_charts::ChartLayout::Sankey
                        | digitaltwin_charts::ChartLayout::Stream
                        | digitaltwin_charts::ChartLayout::Radar
                ) && (board_switched
                    || self.charts.get(id).is_none_or(|previous| {
                        previous.layout != next.layout
                            || previous.sankey_entrance_changed(next)
                            || previous.river_entrance_changed(next)
                    }))
            {
                self.chart_interactions.remove(id);
            }
        }
        self.charts = charts;
        self.controls = controls;
        self.media = media;
        self.kits = kits;
        self.hydrate_kits_and_embedded_solvers(board_switched);
        if !board_switched && !self.runtime_node_states.is_empty() {
            let saved: Vec<(String, String, String)> = self
                .runtime_node_states
                .iter()
                .map(|((slot_k, node_k), st)| (slot_k.clone(), node_k.clone(), st.clone()))
                .collect();
            for (slot_k, node_k, st) in saved {
                let _ = self.switch_node_state(&slot_k, &node_k, &st);
            }
        }
        self.live_node_patch_records.clear();
        self.live_node_patch_index.clear();
        self.live_patch_order.clear();
        self.twin_node_index_cache = None;
        self.chart_hit_synced_pos = None;
        self.scene_revision = self.scene_revision.wrapping_add(1);
        self.dirty_draw = true;
    }

    /// Returns the monotonic live node patch sequence counter for O(1) idle checks.
    #[must_use]
    pub fn live_node_patch_seq(&self) -> u64 {
        self.live_node_patch_seq
    }

    /// Collects the latest coalesced [`LiveNodePatchRecord`] entries with `seq > last_seq`
    /// belonging to `expected_twin_id` (`None` for standalone `SceneView::Scene`) in
    /// chronological order.
    #[must_use]
    pub fn collect_live_node_patches_since(
        &self,
        last_seq: u64,
        expected_twin_id: Option<&str>,
    ) -> Vec<&LiveNodePatchRecord> {
        if self.live_node_patch_seq <= last_seq || self.live_node_patch_records.is_empty() {
            return Vec::new();
        }
        let mut out: Vec<&LiveNodePatchRecord> = Vec::new();
        if self
            .live_patch_order
            .first()
            .is_some_and(|(s, _)| *s > last_seq + 1)
            && self.live_patch_order.len() < self.live_node_patch_records.len()
        {
            for rec in &self.live_node_patch_records {
                if rec.seq > last_seq && rec.embedded_layer_id.as_deref() == expected_twin_id {
                    out.push(rec);
                }
            }
            out.sort_unstable_by_key(|rec| rec.seq);
            return out;
        }
        for &(seq, idx) in self.live_patch_order.iter().rev() {
            if seq <= last_seq {
                break;
            }
            if let Some(rec) = self.live_node_patch_records.get(idx)
                && rec.seq == seq
                && rec.embedded_layer_id.as_deref() == expected_twin_id
            {
                out.push(rec);
            }
        }
        out.reverse();
        out
    }

    /// Applies O(K) partial updates (`position`, `rotation_deg`, `scale`, `visible`, `opacity`)
    /// directly onto existing 3D scene nodes without rebuilding, re-verifying, or re-fingerprinting
    /// the full scene document.
    ///
    /// # Errors
    /// Returns an error if the target 3D scene slot or `TwinSceneDocument` cannot be resolved.
    pub fn patch_3d_nodes(
        &mut self,
        slot_id: &str,
        patches: &[NodeLivePatch],
    ) -> Result<u32, String> {
        let embedded_layer_id = self.resolve_target_board_id(slot_id)?;
        let Self {
            doc,
            twin_node_index_cache,
            live_node_patch_seq,
            live_node_patch_records,
            live_node_patch_index,
            live_patch_order,
            scene_revision,
            dirty_draw,
            ..
        } = self;
        let board = match embedded_layer_id.as_deref() {
            Some(id) => doc
                .active_board
                .layers
                .iter_mut()
                .find(|l| l.id == id)
                .and_then(|l| l.twin_scene.as_deref_mut())
                .or_else(|| {
                    doc.backboard.as_mut().and_then(|b| {
                        b.layers
                            .iter_mut()
                            .find(|l| l.id == id)
                            .and_then(|l| l.twin_scene.as_deref_mut())
                    })
                })
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &mut doc.active_board,
        };
        let twin_doc = board
            .twin_scene_doc
            .as_mut()
            .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?;

        if patches.is_empty() {
            return Ok(0);
        }

        let doc_ptr = std::ptr::from_ref(twin_doc) as usize;
        let nodes_len = twin_doc.nodes.len();
        let cache_valid = twin_node_index_cache
            .as_ref()
            .is_some_and(|(p, l, _)| *p == doc_ptr && *l == nodes_len);
        if !cache_valid {
            let mut idx_map = HashMap::with_capacity(nodes_len);
            for (idx, n) in twin_doc.nodes.iter().enumerate() {
                if !n.id.is_empty() {
                    idx_map.entry(n.id.clone()).or_insert(idx);
                }
            }
            *twin_node_index_cache = Some((doc_ptr, nodes_len, idx_map));
        }

        let mut updated_count = 0_u32;
        let mut needs_revision_bump = false;

        for patch in patches {
            let node_id = patch.node_id.as_str();
            if node_id.is_empty() {
                continue;
            }
            let cached_idx = twin_node_index_cache
                .as_ref()
                .and_then(|(_, _, m)| m.get(node_id).copied());
            let idx = match cached_idx {
                Some(i) if twin_doc.nodes.get(i).is_some_and(|n| n.id == node_id) => i,
                None => continue,
                Some(_) => {
                    let mut idx_map = HashMap::with_capacity(twin_doc.nodes.len());
                    for (i, n) in twin_doc.nodes.iter().enumerate() {
                        if !n.id.is_empty() {
                            idx_map.entry(n.id.clone()).or_insert(i);
                        }
                    }
                    let found = idx_map.get(node_id).copied();
                    *twin_node_index_cache = Some((doc_ptr, twin_doc.nodes.len(), idx_map));
                    let Some(i) = found else {
                        continue;
                    };
                    i
                }
            };

            let node = &mut twin_doc.nodes[idx];
            let mut pos_changed = false;
            let mut rot_changed = false;
            let mut scale_changed = false;
            let mut vis_changed = false;
            let mut opacity_changed = false;

            if (patch.flags & NODE_PATCH_POSITION) != 0
                && patch.position.iter().all(|v| v.is_finite())
                && node.position != patch.position
            {
                node.position = patch.position;
                pos_changed = true;
            }
            if (patch.flags & NODE_PATCH_ROTATION_DEG) != 0
                && patch.rotation_deg.iter().all(|v| v.is_finite())
                && node.rotation_deg != patch.rotation_deg
            {
                node.rotation_deg = patch.rotation_deg;
                rot_changed = true;
            }
            if (patch.flags & NODE_PATCH_SCALE) != 0
                && patch.scale.iter().all(|v| v.is_finite())
                && node.scale != patch.scale
            {
                node.scale = patch.scale;
                scale_changed = true;
            }
            if (patch.flags & NODE_PATCH_VISIBLE) != 0 && node.visible != patch.visible {
                node.visible = patch.visible;
                vis_changed = true;
            }
            if (patch.flags & NODE_PATCH_OPACITY) != 0 && patch.opacity.is_finite() {
                let clamped = patch.opacity.clamp(0.0, 1.0);
                if (node.opacity - clamped).abs() > 1e-6 {
                    node.opacity = clamped;
                    opacity_changed = true;
                }
            }

            let tf_changed = pos_changed || rot_changed || scale_changed;
            if !tf_changed && !vis_changed && !opacity_changed {
                continue;
            }
            updated_count = updated_count.saturating_add(1);

            let has_indep_origin = node
                .independent_origin
                .as_ref()
                .is_some_and(|origin| origin.enabled);
            if opacity_changed || has_indep_origin {
                needs_revision_bump = true;
                continue;
            }

            let mut applied_flags = 0_u32;
            if pos_changed {
                applied_flags |= NODE_PATCH_POSITION;
            }
            if rot_changed {
                applied_flags |= NODE_PATCH_ROTATION_DEG;
            }
            if scale_changed {
                applied_flags |= NODE_PATCH_SCALE;
            }
            if vis_changed {
                applied_flags |= NODE_PATCH_VISIBLE;
            }

            *live_node_patch_seq = live_node_patch_seq.wrapping_add(1);
            let seq = *live_node_patch_seq;
            let key_ref = OptStrPairRef(embedded_layer_id.as_deref(), node.id.as_str());
            let rec_idx = if let Some(&idx) = live_node_patch_index.get(&key_ref) {
                let rec = &mut live_node_patch_records[idx];
                rec.seq = seq;
                if tf_changed {
                    rec.transform_seq = seq;
                }
                if vis_changed {
                    rec.visible_seq = seq;
                }
                rec.patch.flags = applied_flags;
                rec.patch.position = node.position;
                rec.patch.rotation_deg = node.rotation_deg;
                rec.patch.scale = node.scale;
                rec.patch.visible = node.visible;
                rec.patch.opacity = node.opacity;
                idx
            } else {
                let idx = live_node_patch_records.len();
                live_node_patch_records.push(LiveNodePatchRecord {
                    seq,
                    transform_seq: if tf_changed { seq } else { 0 },
                    visible_seq: if vis_changed { seq } else { 0 },
                    embedded_layer_id: embedded_layer_id.clone(),
                    patch: NodeLivePatch {
                        node_id: node.id.clone(),
                        flags: applied_flags,
                        position: node.position,
                        rotation_deg: node.rotation_deg,
                        scale: node.scale,
                        visible: node.visible,
                        opacity: node.opacity,
                    },
                });
                live_node_patch_index.insert((embedded_layer_id.clone(), node.id.clone()), idx);
                idx
            };
            live_patch_order.push((seq, rec_idx));
            let compact_threshold = live_node_patch_records.len().saturating_mul(2).max(512);
            if live_patch_order.len() > compact_threshold {
                live_patch_order.clear();
                live_patch_order.extend(
                    live_node_patch_records
                        .iter()
                        .enumerate()
                        .map(|(idx, r)| (r.seq, idx)),
                );
                live_patch_order.sort_unstable_by_key(|(s, _)| *s);
            }
        }

        if needs_revision_bump {
            *scene_revision = scene_revision.wrapping_add(1);
        }
        if updated_count > 0 {
            *dirty_draw = true;
        }
        Ok(updated_count)
    }

    /// Sets or clears alarm highlight and emissive glow color on a 3D scene node.
    ///
    /// Passing `color: None` (or empty) or `intensity <= 0.0` restores the node's original
    /// highlight and material state.
    ///
    /// # Errors
    /// Returns an error if the target 3D scene slot or node cannot be resolved.
    pub fn set_node_highlight_emissive(
        &mut self,
        slot_id: &str,
        node_id: &str,
        color: Option<&str>,
        intensity: f32,
        pulse_hz: f32,
    ) -> Result<bool, String> {
        let target_id = node_id.trim();
        if target_id.is_empty() {
            return Err("node_id 不能为空".to_owned());
        }
        let embedded_layer_id = self.resolve_target_board_id(slot_id)?;
        let board = match embedded_layer_id.as_deref() {
            Some(id) => self
                .doc
                .active_board
                .layers
                .iter_mut()
                .find(|l| l.id == id)
                .and_then(|l| l.twin_scene.as_deref_mut())
                .or_else(|| {
                    self.doc.backboard.as_mut().and_then(|b| {
                        b.layers
                            .iter_mut()
                            .find(|l| l.id == id)
                            .and_then(|l| l.twin_scene.as_deref_mut())
                    })
                })
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &mut self.doc.active_board,
        };
        let twin_doc = board
            .twin_scene_doc
            .as_mut()
            .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?;
        let Some(node_idx) = twin_doc
            .nodes
            .iter()
            .position(|n| n.id == target_id || (!n.name.is_empty() && n.name == target_id))
        else {
            return Err(format!("未找到目标 3D 节点: {target_id}"));
        };

        let resolved_node_id = twin_doc.nodes[node_idx].id.clone();
        let dyn_mat_id = format!("__lua_emissive:{resolved_node_id}");
        let trimmed_color = color.map(str::trim).filter(|c| !c.is_empty());
        let clamped_intensity = if intensity.is_finite() {
            intensity.clamp(0.0, 16.0)
        } else {
            0.0
        };
        let clamped_pulse = if pulse_hz.is_finite() {
            pulse_hz.clamp(0.0, 20.0)
        } else {
            0.0
        };
        let enable = trimmed_color.is_some() && clamped_intensity > 0.0;

        if enable {
            let hex = trimmed_color.unwrap_or("#ff2d2d");
            let node = &twin_doc.nodes[node_idx];
            let intensity_matches = matches!(
                node.extra_props.get("emissiveIntensity"),
                Some(TwinPropValue::Float(v)) if (*v - f64::from(clamped_intensity)).abs() < 1e-4
            );
            let pulse_matches = matches!(
                node.extra_props.get("alarmPulseHz"),
                Some(TwinPropValue::Float(v)) if (*v - f64::from(clamped_pulse)).abs() < 1e-4
            );
            let mat_matches = twin_doc
                .materials
                .iter()
                .find(|m| m.id == dyn_mat_id)
                .and_then(|m| m.pbr.as_ref())
                .is_some_and(|pbr| {
                    pbr.emissive_color == hex
                        && (pbr.emissive_intensity - clamped_intensity).abs() < 1e-4
                        && !pbr.emissive_night_only
                });
            if node.material_id.as_deref() == Some(dyn_mat_id.as_str())
                && node.highlight_color.as_deref() == Some(hex)
                && node.highlight_on_pick
                && matches!(
                    node.extra_props.get("highlight-on-pick"),
                    Some(TwinPropValue::Bool(true))
                )
                && matches!(
                    node.extra_props.get("highlighted"),
                    Some(TwinPropValue::Bool(true))
                )
                && matches!(
                    node.extra_props.get("highlight-color"),
                    Some(TwinPropValue::Str(s)) if s == hex
                )
                && matches!(
                    node.extra_props.get("emissiveColor"),
                    Some(TwinPropValue::Str(s)) if s == hex
                )
                && intensity_matches
                && pulse_matches
                && mat_matches
            {
                return Ok(false);
            }
        } else {
            let node = &twin_doc.nodes[node_idx];
            let has_dyn_mat = twin_doc.materials.iter().any(|m| m.id == dyn_mat_id);
            let has_lua_highlight_active = node.material_id.as_deref() == Some(dyn_mat_id.as_str())
                || has_dyn_mat
                || node.extra_props.contains_key("emissiveColor")
                || node.extra_props.contains_key("emissiveIntensity")
                || node.extra_props.contains_key("alarmPulseHz");
            if !has_lua_highlight_active {
                return Ok(false);
            }
        }

        {
            let node = &mut twin_doc.nodes[node_idx];
            if !node.extra_props.contains_key("__base:luaHighlightColor") {
                node.extra_props.insert(
                    "__base:luaHighlightColor".to_owned(),
                    TwinPropValue::Str(node.highlight_color.clone().unwrap_or_default()),
                );
            }
            if !node.extra_props.contains_key("__base:luaHighlightOnPick") {
                node.extra_props.insert(
                    "__base:luaHighlightOnPick".to_owned(),
                    TwinPropValue::Bool(node.highlight_on_pick),
                );
            }
            if !node
                .extra_props
                .contains_key("__base:luaHighlightOnPickProp")
            {
                let saved = match node.extra_props.get("highlight-on-pick") {
                    Some(TwinPropValue::Bool(b)) => TwinPropValue::Bool(*b),
                    _ => TwinPropValue::Str("__absent__".to_owned()),
                };
                node.extra_props
                    .insert("__base:luaHighlightOnPickProp".to_owned(), saved);
            }
            if !node
                .extra_props
                .contains_key("__base:luaHighlightColorProp")
            {
                let saved = match node.extra_props.get("highlight-color") {
                    Some(TwinPropValue::Str(s)) => TwinPropValue::Str(s.clone()),
                    _ => TwinPropValue::Str("__absent__".to_owned()),
                };
                node.extra_props
                    .insert("__base:luaHighlightColorProp".to_owned(), saved);
            }
            if !node.extra_props.contains_key("__base:luaMaterialId") {
                node.extra_props.insert(
                    "__base:luaMaterialId".to_owned(),
                    TwinPropValue::Str(node.material_id.clone().unwrap_or_default()),
                );
            }
            if !node.extra_props.contains_key("__base:luaHighlighted") {
                let prev_hl = matches!(
                    node.extra_props.get("highlighted"),
                    Some(TwinPropValue::Bool(true))
                );
                node.extra_props.insert(
                    "__base:luaHighlighted".to_owned(),
                    TwinPropValue::Bool(prev_hl),
                );
            }
        }

        if enable {
            let hex = trimmed_color.unwrap_or("#ff2d2d").to_owned();
            let base_mat_id = match twin_doc.nodes[node_idx]
                .extra_props
                .get("__base:luaMaterialId")
            {
                Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            };
            let mut pbr_cfg = base_mat_id
                .as_deref()
                .and_then(|mid| twin_doc.materials.iter().find(|m| m.id == mid))
                .and_then(|m| m.pbr.clone())
                .unwrap_or_default();
            if base_mat_id.is_none()
                && let Some(TwinPropValue::Str(col)) =
                    twin_doc.nodes[node_idx].extra_props.get("color")
                && !col.trim().is_empty()
            {
                pbr_cfg.albedo_color = col.clone();
            }
            pbr_cfg.emissive_color = hex.clone();
            pbr_cfg.emissive_intensity = clamped_intensity;
            pbr_cfg.emissive_night_only = false;

            if let Some(existing) = twin_doc.materials.iter_mut().find(|m| m.id == dyn_mat_id) {
                existing.pbr = Some(pbr_cfg);
            } else {
                twin_doc.materials.push(TwinMaterialDef {
                    id: dyn_mat_id.clone(),
                    name: format!("Lua Emissive ({resolved_node_id})"),
                    kind: TwinMaterialKind::Pbr,
                    pbr: Some(pbr_cfg),
                    ..TwinMaterialDef::default()
                });
            }

            let node = &mut twin_doc.nodes[node_idx];
            node.highlight_color = Some(hex.clone());
            node.highlight_on_pick = true;
            node.material_id = Some(dyn_mat_id);
            node.extra_props
                .insert("highlight-on-pick".to_owned(), TwinPropValue::Bool(true));
            node.extra_props
                .insert("highlighted".to_owned(), TwinPropValue::Bool(true));
            node.extra_props.insert(
                "highlight-color".to_owned(),
                TwinPropValue::Str(hex.clone()),
            );
            node.extra_props
                .insert("emissiveColor".to_owned(), TwinPropValue::Str(hex));
            node.extra_props.insert(
                "emissiveIntensity".to_owned(),
                TwinPropValue::Float(f64::from(clamped_intensity)),
            );
            node.extra_props.insert(
                "alarmPulseHz".to_owned(),
                TwinPropValue::Float(f64::from(clamped_pulse)),
            );
        } else {
            twin_doc.materials.retain(|m| m.id != dyn_mat_id);
            let node = &mut twin_doc.nodes[node_idx];
            node.highlight_color = match node.extra_props.get("__base:luaHighlightColor") {
                Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            };
            if let Some(TwinPropValue::Bool(b)) = node.extra_props.get("__base:luaHighlightOnPick")
            {
                node.highlight_on_pick = *b;
            }
            match node
                .extra_props
                .get("__base:luaHighlightOnPickProp")
                .cloned()
            {
                Some(TwinPropValue::Bool(b)) => {
                    node.extra_props
                        .insert("highlight-on-pick".to_owned(), TwinPropValue::Bool(b));
                }
                _ => {
                    node.extra_props.remove("highlight-on-pick");
                }
            }
            match node
                .extra_props
                .get("__base:luaHighlightColorProp")
                .cloned()
            {
                Some(TwinPropValue::Str(s)) if s != "__absent__" => {
                    node.extra_props
                        .insert("highlight-color".to_owned(), TwinPropValue::Str(s));
                }
                _ => {
                    node.extra_props.remove("highlight-color");
                }
            }
            node.material_id = match node.extra_props.get("__base:luaMaterialId") {
                Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            };
            if let Some(TwinPropValue::Bool(prev_hl)) =
                node.extra_props.get("__base:luaHighlighted")
            {
                if *prev_hl {
                    node.extra_props
                        .insert("highlighted".to_owned(), TwinPropValue::Bool(true));
                } else {
                    node.extra_props.remove("highlighted");
                }
            } else {
                node.extra_props.remove("highlighted");
            }
            node.extra_props.remove("emissiveColor");
            node.extra_props.remove("emissiveIntensity");
            node.extra_props.remove("alarmPulseHz");
        }

        self.scene_revision = self.scene_revision.wrapping_add(1);
        self.dirty_draw = true;
        Ok(true)
    }

    /// Controls glTF or procedural animation playback on a 3D scene node (and any child animation
    /// piece nodes) without exposing ECS world references to Lua.
    ///
    /// # Errors
    /// Returns an error if the target 3D scene slot or node cannot be resolved.
    #[allow(clippy::too_many_arguments)]
    pub fn control_node_animation(
        &mut self,
        slot_id: &str,
        node_id: &str,
        action: AnimationControlAction,
        clip_name: Option<&str>,
        speed: Option<f32>,
        loop_anim: Option<bool>,
        frame: Option<f32>,
    ) -> Result<bool, String> {
        let target_id = node_id.trim();
        if target_id.is_empty() {
            return Err("node_id 不能为空".to_owned());
        }
        let embedded_layer_id = self.resolve_target_board_id(slot_id)?;
        let board = match embedded_layer_id.as_deref() {
            Some(id) => self
                .doc
                .active_board
                .layers
                .iter_mut()
                .find(|l| l.id == id)
                .and_then(|l| l.twin_scene.as_deref_mut())
                .or_else(|| {
                    self.doc.backboard.as_mut().and_then(|b| {
                        b.layers
                            .iter_mut()
                            .find(|l| l.id == id)
                            .and_then(|l| l.twin_scene.as_deref_mut())
                    })
                })
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &mut self.doc.active_board,
        };
        let twin_doc = board
            .twin_scene_doc
            .as_mut()
            .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?;
        let Some(node_idx) = twin_doc
            .nodes
            .iter()
            .position(|n| n.id == target_id || (!n.name.is_empty() && n.name == target_id))
        else {
            return Err(format!("未找到目标 3D 节点: {target_id}"));
        };

        let resolved_node_id = twin_doc.nodes[node_idx].id.clone();
        let trimmed_clip = clip_name.map(str::trim).filter(|c| !c.is_empty());
        let clamped_speed = speed.filter(|v| v.is_finite()).map(|v| v.clamp(0.0, 100.0));
        let clamped_frame = frame.filter(|v| v.is_finite()).map(|v| v.max(0.0));

        let apply_anim_props = |n: &mut TwinSceneNode| -> bool {
            let mut changed = false;
            if let Some(TwinNodePayload::GltfModel { active_clip, .. }) = n.payload.as_mut()
                && let Some(clip) = trimmed_clip
                && active_clip.as_deref() != Some(clip)
            {
                *active_clip = Some(clip.to_owned());
                changed = true;
            }
            if let Some(clip) = trimmed_clip {
                if !matches!(n.extra_props.get("animation-name"), Some(TwinPropValue::Str(s)) if s == clip)
                {
                    n.extra_props.insert(
                        "animation-name".to_owned(),
                        TwinPropValue::Str(clip.to_owned()),
                    );
                    changed = true;
                }
                if !matches!(n.extra_props.get("activeClip"), Some(TwinPropValue::Str(s)) if s == clip)
                {
                    n.extra_props
                        .insert("activeClip".to_owned(), TwinPropValue::Str(clip.to_owned()));
                    changed = true;
                }
            }
            if let Some(spd) = clamped_speed {
                let spd_f64 = f64::from(spd);
                if !matches!(n.extra_props.get("animation-speed"), Some(TwinPropValue::Float(v)) if (*v - spd_f64).abs() < 1e-4)
                {
                    n.extra_props
                        .insert("animation-speed".to_owned(), TwinPropValue::Float(spd_f64));
                    changed = true;
                }
            }
            if let Some(lp) = loop_anim
                && n.extra_props.get("animation-loop") != Some(&TwinPropValue::Bool(lp))
            {
                n.extra_props
                    .insert("animation-loop".to_owned(), TwinPropValue::Bool(lp));
                changed = true;
            }
            match action {
                AnimationControlAction::Play => {
                    if n.extra_props.get("play-animation") != Some(&TwinPropValue::Bool(true)) {
                        n.extra_props
                            .insert("play-animation".to_owned(), TwinPropValue::Bool(true));
                        changed = true;
                    }
                    if let Some(fr) = clamped_frame {
                        let fr_f64 = f64::from(fr);
                        if !matches!(n.extra_props.get("animation-go-frame"), Some(TwinPropValue::Float(v)) if (*v - fr_f64).abs() < 1e-4)
                        {
                            n.extra_props.insert(
                                "animation-go-frame".to_owned(),
                                TwinPropValue::Float(fr_f64),
                            );
                            changed = true;
                        }
                    } else if n.extra_props.remove("animation-go-frame").is_some() {
                        changed = true;
                    }
                }
                AnimationControlAction::Pause => {
                    if n.extra_props.get("play-animation") != Some(&TwinPropValue::Bool(false)) {
                        n.extra_props
                            .insert("play-animation".to_owned(), TwinPropValue::Bool(false));
                        changed = true;
                    }
                }
                AnimationControlAction::Stop => {
                    if n.extra_props.get("play-animation") != Some(&TwinPropValue::Bool(false)) {
                        n.extra_props
                            .insert("play-animation".to_owned(), TwinPropValue::Bool(false));
                        changed = true;
                    }
                    let fr_f64 = f64::from(clamped_frame.unwrap_or(0.0));
                    if !matches!(n.extra_props.get("animation-go-frame"), Some(TwinPropValue::Float(v)) if (*v - fr_f64).abs() < 1e-4)
                    {
                        n.extra_props.insert(
                            "animation-go-frame".to_owned(),
                            TwinPropValue::Float(fr_f64),
                        );
                        changed = true;
                    }
                }
                AnimationControlAction::Seek => {
                    let fr_f64 = f64::from(clamped_frame.unwrap_or(0.0));
                    if !matches!(n.extra_props.get("animation-go-frame"), Some(TwinPropValue::Float(v)) if (*v - fr_f64).abs() < 1e-4)
                    {
                        n.extra_props.insert(
                            "animation-go-frame".to_owned(),
                            TwinPropValue::Float(fr_f64),
                        );
                        changed = true;
                    }
                }
            }
            changed
        };

        let mut any_changed = apply_anim_props(&mut twin_doc.nodes[node_idx]);

        // Also update child `kitPieceType == "animation"` nodes attached to this model so
        // `build_gltf_anim_config` reflects the runtime playback change consistently.
        let child_indices: Vec<usize> = twin_doc
            .nodes
            .iter()
            .enumerate()
            .filter_map(|(idx, candidate)| {
                let is_child = candidate.parent_id.as_deref() == Some(resolved_node_id.as_str());
                let is_anim = matches!(
                    candidate
                        .extra_props
                        .get("kitPieceType")
                        .or_else(|| candidate.extra_props.get("pieceType")),
                    Some(TwinPropValue::Str(s))
                        if matches!(
                            s.trim().to_ascii_lowercase().as_str(),
                            "animation" | "animation-player"
                        )
                );
                (idx != node_idx && is_child && is_anim).then_some(idx)
            })
            .collect();
        for cidx in child_indices {
            any_changed |= apply_anim_props(&mut twin_doc.nodes[cidx]);
        }

        if any_changed {
            self.scene_revision = self.scene_revision.wrapping_add(1);
            self.dirty_draw = true;
        }
        Ok(any_changed)
    }

    /// Updates the floating 3D badge / marker label text and optional styling on a 3D scene node.
    ///
    /// # Errors
    /// Returns an error if the target 3D scene slot or node cannot be resolved.
    pub fn set_node_badge_text(
        &mut self,
        slot_id: &str,
        node_id: &str,
        item_key: Option<&str>,
        text: &str,
        text_color: Option<&str>,
        font_size: Option<f32>,
    ) -> Result<bool, String> {
        let target_id = node_id.trim();
        if target_id.is_empty() {
            return Err("node_id 不能为空".to_owned());
        }
        let embedded_layer_id = self.resolve_target_board_id(slot_id)?;
        let board = match embedded_layer_id.as_deref() {
            Some(id) => self
                .doc
                .active_board
                .layers
                .iter_mut()
                .find(|l| l.id == id)
                .and_then(|l| l.twin_scene.as_deref_mut())
                .or_else(|| {
                    self.doc.backboard.as_mut().and_then(|b| {
                        b.layers
                            .iter_mut()
                            .find(|l| l.id == id)
                            .and_then(|l| l.twin_scene.as_deref_mut())
                    })
                })
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &mut self.doc.active_board,
        };
        let twin_doc = board
            .twin_scene_doc
            .as_mut()
            .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?;
        let Some(node) = twin_doc
            .nodes
            .iter_mut()
            .find(|n| n.id == target_id || (!n.name.is_empty() && n.name == target_id))
        else {
            return Err(format!("未找到目标 3D 节点: {target_id}"));
        };

        let key_filter = item_key.map(str::trim).filter(|k| !k.is_empty());
        let trimmed_color = text_color.map(str::trim).filter(|c| !c.is_empty());
        let clamped_font = font_size
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(9.0, 150.0));

        let mut changed = false;
        if let Some(TwinNodePayload::Marker { states, items, .. }) = node.payload.as_mut() {
            let mut matched_any = false;
            for item in items.iter_mut() {
                if key_filter.is_none_or(|k| item.key == k) {
                    if item.name != text {
                        item.name = text.to_owned();
                        changed = true;
                    }
                    matched_any = true;
                }
            }
            if !matched_any
                && key_filter.is_none()
                && let Some(first_state) = states.first_mut()
                && first_state.label != text
            {
                first_state.label = text.to_owned();
                changed = true;
            }
            for st in states.iter_mut() {
                if let Some(col) = trimmed_color
                    && st.text_color != col
                {
                    st.text_color = col.to_owned();
                    changed = true;
                }
                if let Some(sz) = clamped_font
                    && (st.text_size - sz).abs() >= 1e-4
                {
                    st.text_size = sz;
                    changed = true;
                }
            }
        }

        if !matches!(node.extra_props.get("markText"), Some(TwinPropValue::Str(s)) if s == text) {
            node.extra_props
                .insert("markText".to_owned(), TwinPropValue::Str(text.to_owned()));
            changed = true;
        }
        if !matches!(node.extra_props.get("mark-text"), Some(TwinPropValue::Str(s)) if s == text) {
            node.extra_props
                .insert("mark-text".to_owned(), TwinPropValue::Str(text.to_owned()));
            changed = true;
        }
        if node.extra_props.get("showText") != Some(&TwinPropValue::Bool(true)) {
            node.extra_props
                .insert("showText".to_owned(), TwinPropValue::Bool(true));
            changed = true;
        }
        if node.extra_props.get("mark-follow-text") != Some(&TwinPropValue::Bool(true)) {
            node.extra_props
                .insert("mark-follow-text".to_owned(), TwinPropValue::Bool(true));
            changed = true;
        }
        if text.is_empty() {
            if node.extra_props.remove("__lua_badge_text").is_some() {
                changed = true;
            }
        } else if !matches!(node.extra_props.get("__lua_badge_text"), Some(TwinPropValue::Str(s)) if s == text)
        {
            node.extra_props.insert(
                "__lua_badge_text".to_owned(),
                TwinPropValue::Str(text.to_owned()),
            );
            changed = true;
        }
        if let Some(col) = trimmed_color
            && !matches!(node.extra_props.get("mark-text-color"), Some(TwinPropValue::Str(s)) if s == col)
        {
            node.extra_props.insert(
                "mark-text-color".to_owned(),
                TwinPropValue::Str(col.to_owned()),
            );
            changed = true;
        }
        if let Some(sz) = clamped_font {
            let sz_f64 = f64::from(sz);
            if !matches!(node.extra_props.get("mark-text-font-size"), Some(TwinPropValue::Float(v)) if (*v - sz_f64).abs() < 1e-4)
            {
                node.extra_props.insert(
                    "mark-text-font-size".to_owned(),
                    TwinPropValue::Float(sz_f64),
                );
                changed = true;
            }
        }

        // Overlay2d reads updated badge text directly from `TwinSurfaceState::doc` on redraw
        // (zero 3D mesh rebuild required).
        if changed {
            self.dirty_draw = true;
        }
        Ok(changed)
    }

    /// Returns active zero-rebuild transform state targets keyed by `node_id`.
    #[must_use]
    pub fn live_transform_targets(&self) -> &HashMap<String, crate::registry::NodeTransformTarget> {
        &self.live_transform_targets
    }

    /// Hydrates any [`KitKind::Scene3D`] kit payloads into `layer.twin_scene` and synchronizes
    /// embedded camera solvers (`active_board`, `backboard`, `foreboard`).
    pub fn hydrate_kits_and_embedded_solvers(&mut self, reset_poses: bool) {
        hydrate_scene3d_kits_into_doc(&mut self.doc, &self.kits);
        let mut seen_embedded = HashSet::new();
        for board in [&mut self.doc.active_board]
            .into_iter()
            .chain(self.doc.backboard.as_mut())
            .chain(self.doc.foreboard.as_mut())
        {
            for layer in &mut board.layers {
                if let Some(twin) = layer.twin_scene.as_deref_mut() {
                    seen_embedded.insert(layer.id.clone());
                    let solver = self
                        .embedded_solvers
                        .entry(layer.id.clone())
                        .or_insert_with(|| CameraSolverState::new(twin.camera));
                    let embedded_gesture = !reset_poses
                        && matches!(
                            &self.gesture,
                            Some(
                                Gesture::EmbeddedOrbit3D { layer_id, .. }
                                    | Gesture::EmbeddedPan3D { layer_id, .. }
                            ) if layer_id == &layer.id
                        );
                    solver.sync_with_document_preserving_gesture(
                        twin.twin_scene_doc.as_ref(),
                        twin.camera,
                        reset_poses,
                        embedded_gesture,
                    );
                    twin.camera = solver.pose;
                }
            }
        }
        self.embedded_solvers
            .retain(|id, _| seen_embedded.contains(id));
    }

    /// Updates or attaches a decoded `DTKT` snapshot for an existing document layer.
    pub fn update_kit(&mut self, id: &str, kit: KitVisual) -> bool {
        let has_layer = self.kits.contains_key(id)
            || [
                Some(&self.doc.active_board),
                self.doc.foreboard.as_ref(),
                self.doc.backboard.as_ref(),
            ]
            .into_iter()
            .flatten()
            .any(|board| board.layers.iter().any(|layer| layer.id == id));
        if !has_layer {
            return false;
        }
        let is_scene3d = kit.kind == KitKind::Scene3D;
        if is_scene3d {
            for board in [&mut self.doc.active_board]
                .into_iter()
                .chain(self.doc.backboard.as_mut())
                .chain(self.doc.foreboard.as_mut())
            {
                for layer in &mut board.layers {
                    if layer.id == id {
                        layer.twin_scene = None;
                    }
                }
            }
        }
        self.kits.insert(id.to_owned(), kit);
        if is_scene3d {
            self.hydrate_kits_and_embedded_solvers(true);
            self.scene_revision = self.scene_revision.wrapping_add(1);
        }
        self.dirty_draw = true;
        true
    }

    /// Applies a low-frequency decoder runtime push for one media layer.
    pub fn update_media_runtime(&mut self, id: &str, runtime: MediaRuntime) {
        if self.media.contains_key(id) {
            self.media_runtimes.insert(id.to_owned(), runtime);
            self.dirty_draw = true;
        }
    }

    /// Returns whether any visible layer on the active board stacks uses the built-in world relief
    /// animated backdrop (either typed `media-video`/`media-image` or legacy `panel_background_media_key`).
    #[must_use]
    pub fn has_world_relief_layer(&self) -> bool {
        if self.doc.active_board.view != SceneView::Board {
            return false;
        }
        for board in [
            self.doc.foreboard.as_ref(),
            Some(&self.doc.active_board),
            self.doc.backboard.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            for layer in &board.layers {
                if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
                    || layer.style.opacity <= 0.005
                {
                    continue;
                }
                if self
                    .media
                    .get(&layer.id)
                    .is_some_and(digitaltwin_media::world_relief::is_world_relief_media)
                {
                    return true;
                }
                if layer
                    .style
                    .panel_background_media_key
                    .as_deref()
                    .is_some_and(digitaltwin_media::world_relief::is_world_relief_source)
                {
                    return true;
                }
            }
        }
        false
    }

    /// Returns whether any visible world relief layer is currently playing (drives continuous redraw
    /// without spinning idle boards that contain no playing world relief map).
    #[must_use]
    pub fn has_active_world_relief_animation(&self) -> bool {
        if self.doc.active_board.view != SceneView::Board {
            return false;
        }
        for board in [
            self.doc.foreboard.as_ref(),
            Some(&self.doc.active_board),
            self.doc.backboard.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            for layer in &board.layers {
                if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
                    || layer.style.opacity <= 0.005
                {
                    continue;
                }
                if let Some(media) = self.media.get(&layer.id) {
                    let rt = self
                        .media_runtimes
                        .get(&layer.id)
                        .copied()
                        .unwrap_or_default();
                    if digitaltwin_media::world_relief::is_world_relief_playing(media, &rt) {
                        return true;
                    }
                    continue;
                }
                if layer
                    .style
                    .panel_background_media_key
                    .as_deref()
                    .is_some_and(digitaltwin_media::world_relief::is_world_relief_source)
                {
                    return true;
                }
            }
        }
        false
    }

    /// Restarts the interaction and animation state of one existing chart layer.
    pub fn reload_chart(&mut self, id: &str) -> bool {
        if !self.charts.contains_key(id) {
            return false;
        }
        self.chart_interactions.remove(id);
        self.chart_hit_synced_pos = None;
        self.dirty_draw = true;
        true
    }

    /// Starts a board carousel transition from `prev_board`.
    pub fn trigger_transition(
        &mut self,
        prev_board: BoardLayerStack,
        prev_charts: FxHashMap<String, Chart>,
        prev_controls: FxHashMap<String, Control>,
        prev_kits: FxHashMap<String, KitVisual>,
        animation: CarouselAnimation,
        duration_sec: f32,
    ) {
        for (id, chart) in prev_charts {
            self.charts.entry(id).or_insert(chart);
        }
        for (id, control) in prev_controls {
            self.controls.entry(id).or_insert(control);
        }
        for (id, kit) in prev_kits {
            self.kits.entry(id).or_insert(kit);
        }
        self.doc.transition = Some(BoardTransition {
            previous: prev_board,
            animation,
            duration_sec: duration_sec.clamp(0.05, 10.0),
            elapsed_sec: 0.0,
        });
        self.chart_hit_synced_pos = None;
        self.dirty_draw = true;
    }

    /// Queues a decoded RGBA image for upload to egui textures.
    pub fn queue_image(&mut self, key: String, width: u32, height: u32, rgba: Vec<u8>) {
        self.pending_images.insert(key, (width, height, rgba));
        self.dirty_draw = true;
    }

    /// Updates zoom mode (`fit` or explicit percentage) and emits `ViewportChanged`.
    pub fn set_zoom(&mut self, fit: bool, percent: f32) {
        self.doc.zoom = if fit {
            ZoomMode::Fit
        } else {
            ZoomMode::Percent(percent.clamp(3.0, 400.0))
        };
        if fit {
            self.doc.pan_offset = [0.0, 0.0];
        }
        self.recompute_transform(true);
        self.chart_hit_synced_pos = None;
        self.dirty_draw = true;
    }

    /// Recenters the editor artboard (`pan_offset = [0, 0]`).
    pub fn center_viewport(&mut self) {
        self.doc.pan_offset = [0.0, 0.0];
        self.recompute_transform(true);
        self.chart_hit_synced_pos = None;
        self.dirty_draw = true;
    }

    /// Updates the active 3D transform gizmo tool mode (`Orbit`, `Translate`, `Rotate`, `Scale`).
    /// Returns `true` when the mode changed.
    pub fn set_gizmo_mode(&mut self, mode: GizmoMode) -> bool {
        if self.gizmo_mode != mode {
            self.gizmo_mode = mode;
            self.hovered_gizmo = None;
            self.dirty_draw = true;
            return true;
        }
        false
    }

    /// Updates the active 3D transform gizmo coordinate frame (`Global` or `Local`).
    /// Returns `true` when the coordinate space changed.
    pub fn set_gizmo_space(&mut self, space: GizmoSpace) -> bool {
        if self.gizmo_space != space {
            self.gizmo_space = space;
            self.dirty_draw = true;
            return true;
        }
        false
    }

    /// Toggles 3D gizmo transform snapping.
    /// Returns `true` when the snap setting changed.
    pub fn set_gizmo_snap(&mut self, enabled: bool) -> bool {
        if self.gizmo_snap != enabled {
            self.gizmo_snap = enabled;
            self.dirty_draw = true;
            return true;
        }
        false
    }

    /// Updates 2D board smart guide visibility and custom ruler guide positions (board design px).
    /// Returns `true` when guide visibility or any finite guide coordinate changed.
    pub fn set_2d_guides(&mut self, visible: bool, vertical: &[f32], horizontal: &[f32]) -> bool {
        let changed = self.guides_visible != visible
            || !self
                .custom_guides_v
                .iter()
                .copied()
                .eq(vertical.iter().copied().filter(|v| v.is_finite()))
            || !self
                .custom_guides_h
                .iter()
                .copied()
                .eq(horizontal.iter().copied().filter(|v| v.is_finite()));
        if !changed {
            return false;
        }
        self.guides_visible = visible;
        self.custom_guides_v.clear();
        self.custom_guides_v
            .extend(vertical.iter().copied().filter(|v| v.is_finite()));
        self.custom_guides_h.clear();
        self.custom_guides_h
            .extend(horizontal.iter().copied().filter(|v| v.is_finite()));
        if !visible {
            self.overlay.snap_guides.clear();
            self.overlay.snap_distance_lines.clear();
        }
        self.dirty_draw = true;
        true
    }

    /// Computes the combined world-space `(min, max)` AABB for `target_node_id` and all of its
    /// visible descendants in `twin_doc`, preferring synced Bevy mesh bounds (`self.node_world_bounds`)
    /// and falling back to transformed `polygon_points` when bounds are not yet populated.
    fn resolve_node_subtree_world_bounds(
        &self,
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        target_node_id: &str,
    ) -> Option<(Vec3, Vec3)> {
        let root_node = twin_doc.nodes.iter().find(|n| {
            n.id == target_node_id
                || matches!(
                    n.extra_props.get("sourceLayerId"),
                    Some(TwinPropValue::Str(s)) if s == target_node_id
                )
                || matches!(
                    n.extra_props.get("cuboidId"),
                    Some(TwinPropValue::Str(s)) if s == target_node_id
                )
        })?;

        let mut children_by_parent: HashMap<&str, Vec<&TwinSceneNode>> = HashMap::new();
        for n in &twin_doc.nodes {
            if let Some(pid) = n.parent_id.as_deref()
                && !pid.is_empty()
                && pid != n.id
            {
                children_by_parent.entry(pid).or_default().push(n);
            }
        }

        let mut visited_nodes: Vec<&TwinSceneNode> = Vec::new();
        let mut stack: Vec<&TwinSceneNode> = vec![root_node];
        let mut seen: HashSet<&str> = HashSet::new();
        while let Some(cur) = stack.pop() {
            if !seen.insert(cur.id.as_str()) {
                continue;
            }
            if !cur.visible && cur.id != root_node.id {
                continue;
            }
            visited_nodes.push(cur);
            if let Some(kids) = children_by_parent.get(cur.id.as_str()) {
                for &kid in kids {
                    stack.push(kid);
                }
            }
        }

        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);

        let is_container = visited_nodes.len() > 1;
        let skip_root_placeholder_bounds = is_container
            && (root_node.kind == TwinNodeKind::TransformGroup
                || matches!(
                    root_node.extra_props.get("isMap3d"),
                    Some(TwinPropValue::Bool(true))
                )
                || matches!(
                    root_node.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s == "model-manager-v2"
                ));
        for n in &visited_nodes {
            if skip_root_placeholder_bounds && n.id == root_node.id {
                continue;
            }
            if let Some(b) = self.node_world_bounds.get(&n.id)
                && b.center.into_iter().chain(b.size).all(f32::is_finite)
            {
                let c = Vec3::from_array(b.center);
                let h = Vec3::from_array(b.size).abs() * 0.5;
                min_p = min_p.min(c - h);
                max_p = max_p.max(c + h);
            }
        }

        if !min_p.x.is_finite()
            && let Some(b) = self.node_world_bounds.get(&root_node.id)
            && b.center.into_iter().chain(b.size).all(f32::is_finite)
        {
            let c = Vec3::from_array(b.center);
            let h = Vec3::from_array(b.size).abs() * 0.5;
            min_p = min_p.min(c - h);
            max_p = max_p.max(c + h);
        }

        if !min_p.x.is_finite() {
            for n in &visited_nodes {
                if let Some(TwinNodePayload::Primitive {
                    polygon_points,
                    height,
                    ..
                }) = &n.payload
                    && !polygon_points.is_empty()
                {
                    let world_mat = Self::v2_node_world_mat4(twin_doc, n);
                    let relief = match n.extra_props.get("mapRelief") {
                        Some(TwinPropValue::Float(v)) if v.is_finite() => *v as f32,
                        _ => 0.0,
                    };
                    let top_y = (*height + relief).max(0.05);
                    for &[px, pz] in polygon_points {
                        if !px.is_finite() || !pz.is_finite() {
                            continue;
                        }
                        let w0 = world_mat.transform_point3(Vec3::new(px, 0.0, pz));
                        let w1 = world_mat.transform_point3(Vec3::new(px, top_y, pz));
                        if w0.is_finite() {
                            min_p = min_p.min(w0);
                            max_p = max_p.max(w0);
                        }
                        if w1.is_finite() {
                            min_p = min_p.min(w1);
                            max_p = max_p.max(w1);
                        }
                    }
                }
            }
        }

        (min_p.x.is_finite() && max_p.x.is_finite()).then_some((min_p, max_p))
    }

    fn is_node_within_map3d(
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        node: &TwinSceneNode,
    ) -> bool {
        if matches!(
            node.extra_props.get("isMap3d"),
            Some(TwinPropValue::Bool(true))
        ) || matches!(
            node.extra_props.get("isMap3dChild"),
            Some(TwinPropValue::Bool(true))
        ) || matches!(
            node.extra_props.get("isMap3dMesh"),
            Some(TwinPropValue::Bool(true))
        ) {
            return true;
        }
        let mut cur = node;
        let mut guard = 0usize;
        while let Some(pid) = cur.parent_id.as_deref()
            && guard < 32
        {
            let Some(parent) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
                break;
            };
            if matches!(
                parent.extra_props.get("isMap3d"),
                Some(TwinPropValue::Bool(true))
            ) {
                return true;
            }
            cur = parent;
            guard += 1;
        }
        false
    }

    /// Resolves the combined world-space `(min, max, is_map3d)` AABB for `target_ids` within
    /// `board`, preferring synced Bevy mesh bounds (`self.node_world_bounds`), then visible
    /// `board.layers`, and finally v2 node world anchors + fallback AABB extents.
    fn resolve_board_target_world_bounds(
        &self,
        board: &BoardLayerStack,
        target_ids: &[String],
    ) -> Option<(Vec3, Vec3, bool)> {
        if target_ids.is_empty() {
            return None;
        }
        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);
        let mut framed_map3d = false;

        for id in target_ids {
            if id.is_empty() || id == "__sky__" {
                continue;
            }
            let mut resolved_one = false;
            if let Some(twin_doc) = board.twin_scene_doc.as_ref() {
                let matched_node = twin_doc.nodes.iter().find(|n| {
                    n.id == *id
                        || matches!(
                            n.extra_props.get("sourceLayerId"),
                            Some(TwinPropValue::Str(s)) if s == id
                        )
                        || matches!(
                            n.extra_props.get("cuboidId"),
                            Some(TwinPropValue::Str(s)) if s == id
                        )
                });
                if matched_node.is_some_and(|n| n.kind == TwinNodeKind::Panorama) {
                    continue;
                }
                if let Some((bmin, bmax)) = self.resolve_node_subtree_world_bounds(twin_doc, id) {
                    min_p = min_p.min(bmin);
                    max_p = max_p.max(bmax);
                    resolved_one = true;
                    if matched_node.is_some_and(|node| Self::is_node_within_map3d(twin_doc, node)) {
                        framed_map3d = true;
                    }
                }
            }
            if !resolved_one
                && let Some(layer) = board.layers.iter().find(|l| !l.hidden && l.id == *id)
            {
                let c = Vec3::from_array(layer.center);
                let h = Vec3::from_array(layer.size).abs() * 0.5;
                if c.is_finite() && h.is_finite() {
                    min_p = min_p.min(c - h);
                    max_p = max_p.max(c + h);
                    resolved_one = true;
                }
            }
            if !resolved_one
                && let Some(twin_doc) = board.twin_scene_doc.as_ref()
                && let Some(node) = twin_doc.nodes.iter().find(|n| {
                    n.visible
                        && n.kind != TwinNodeKind::Panorama
                        && !matches!(
                            n.extra_props.get("isBuiltinGroup"),
                            Some(TwinPropValue::Bool(true))
                        )
                        && (n.id == *id
                            || matches!(
                                n.extra_props.get("sourceLayerId"),
                                Some(TwinPropValue::Str(s)) if s == id
                            )
                            || matches!(
                                n.extra_props.get("cuboidId"),
                                Some(TwinPropValue::Str(s)) if s == id
                            ))
                })
            {
                let anchor = resolve_node_world_anchor(node, twin_doc);
                let half = Vec3::from_array(Self::v2_node_aabb_size(node)).abs() * 0.5;
                if anchor.is_finite() && half.is_finite() {
                    min_p = min_p.min(anchor - half);
                    max_p = max_p.max(anchor + half);
                    if Self::is_node_within_map3d(twin_doc, node) {
                        framed_map3d = true;
                    }
                }
            }
        }

        (min_p.x.is_finite() && max_p.x.is_finite()).then_some((min_p, max_p, framed_map3d))
    }

    fn collect_selected_scene_target_ids(&self) -> Vec<String> {
        let mut target_ids: Vec<String> = self.doc.selected_ids.clone();
        if let Some(sel_node) = self.scene_selected_node_id.as_ref()
            && !target_ids.iter().any(|id| id == sel_node)
        {
            target_ids.push(sel_node.clone());
        }
        for sel_node in &self.scene_selected_node_ids {
            if !target_ids.iter().any(|id| id == sel_node) {
                target_ids.push(sel_node.clone());
            }
        }
        target_ids
    }

    fn resolve_selected_focus_bounds(&self) -> Option<(Vec3, Vec3, bool)> {
        let target_ids = self.collect_selected_scene_target_ids();
        self.resolve_board_target_world_bounds(&self.doc.active_board, &target_ids)
    }

    fn resolve_selected_focus_center(&self) -> Option<[f32; 3]> {
        let (min_p, max_p, _) = self.resolve_selected_focus_bounds()?;
        let center = (min_p + max_p) * 0.5;
        center.is_finite().then(|| center.to_array())
    }

    fn resolve_embedded_selected_focus_center(&self, layer_id: &str) -> Option<[f32; 3]> {
        if self.embedded.active_layer_id.as_deref() != Some(layer_id) {
            return None;
        }
        let mut target_ids = self.embedded.selected_node_ids.clone();
        if let Some(sel) = self.embedded.selected_node_id.as_ref()
            && !target_ids.iter().any(|id| id == sel)
        {
            target_ids.push(sel.clone());
        }
        if target_ids.is_empty() {
            return None;
        }
        let board = self.find_embedded_board(layer_id)?;
        let (min_p, max_p, _) = self.resolve_board_target_world_bounds(board, &target_ids)?;
        let center = (min_p + max_p) * 0.5;
        center.is_finite().then(|| center.to_array())
    }

    /// Frames the currently selected 3D layer(s) or v2 `TwinSceneNode`(s) (including `3D地图` subtrees).
    pub fn frame_selected(&mut self) {
        if self.doc.active_board.view != SceneView::Scene {
            return;
        }
        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);
        let target_ids = self.collect_selected_scene_target_ids();
        let use_selected = !target_ids.is_empty();
        let mut framed_map3d = false;

        if use_selected
            && let Some((bmin, bmax, is_map)) =
                self.resolve_board_target_world_bounds(&self.doc.active_board, &target_ids)
        {
            min_p = bmin;
            max_p = bmax;
            framed_map3d = is_map;
        }

        if !min_p.x.is_finite() && !use_selected {
            for layer in &self.doc.active_board.layers {
                if layer.hidden {
                    continue;
                }
                let c = Vec3::from_array(layer.center);
                let h = Vec3::from_array(layer.size).abs() * 0.5;
                min_p = min_p.min(c - h);
                max_p = max_p.max(c + h);
            }
        }

        let (center, radius) = if min_p.x.is_finite() {
            let c = (min_p + max_p) * 0.5;
            let r = ((max_p - min_p).length() * 0.5).max(0.8);
            (c, r)
        } else {
            (Vec3::new(0.0, 0.7, 0.0), 4.0)
        };

        let active_cam = self.active_scene_camera_def().cloned();
        let min_r = active_cam
            .as_ref()
            .map_or(2.2, |c| c.limits.min_radius.max(0.5));
        let max_r = active_cam
            .as_ref()
            .map_or(500.0, |c| c.limits.max_radius.max(min_r));
        let cam = &mut self.doc.active_board.camera;
        let cur_offset = Vec3::from_array(cam.position) - Vec3::from_array(cam.target);
        let dir = if framed_map3d {
            Vec3::new(0.0, 0.74, 0.68).normalize()
        } else {
            let d = cur_offset.normalize_or(Vec3::new(0.62, 0.48, 0.72).normalize());
            if d.y < 0.25 || d.y > 0.96 {
                let horiz = Vec3::new(d.x, 0.0, d.z).normalize_or(Vec3::Z);
                (horiz * 0.72 + Vec3::Y * 0.69).normalize()
            } else {
                d
            }
        };
        let dist = (radius * if framed_map3d { 2.05 } else { 2.4 }).clamp(min_r, max_r);
        cam.target = center.to_array();
        cam.position = (center + dir * dist).to_array();
        let next_cam = *cam;
        self.fly_to = None;
        self.pending_scene_wheel_commit_sec = None;
        self.camera_solver.transition = None;
        self.camera_solver.reset_to_pose(next_cam);
        self.dirty_draw = true;
        self.outgoing_events.push(CanvasEvent::CameraChanged {
            position: next_cam.position,
            target: next_cam.target,
            commit: true,
        });
    }

    /// Aligns the 3D camera around its current target to a standard orientation preset.
    pub fn set_camera_view(&mut self, preset: CameraViewPreset) {
        if self.doc.active_board.view != SceneView::Scene {
            return;
        }
        let cam = &mut self.doc.active_board.camera;
        let target = Vec3::from_array(cam.target);
        let dist = (Vec3::from_array(cam.position) - target)
            .length()
            .clamp(3.0, 120.0);
        let dir = match preset {
            CameraViewPreset::Perspective => Vec3::new(0.62, 0.48, 0.72).normalize(),
            CameraViewPreset::Right => Vec3::new(1.0, 0.02, 0.0).normalize(),
            CameraViewPreset::Left => Vec3::new(-1.0, 0.02, 0.0).normalize(),
            CameraViewPreset::Top => Vec3::new(0.0, 1.0, 0.02).normalize(),
            CameraViewPreset::Bottom => Vec3::new(0.0, -1.0, 0.02).normalize(),
            CameraViewPreset::Front => Vec3::new(0.0, 0.02, 1.0).normalize(),
            CameraViewPreset::Back => Vec3::new(0.0, 0.02, -1.0).normalize(),
        };
        cam.position = (target + dir * dist).to_array();
        let next_cam = *cam;
        self.pending_scene_wheel_commit_sec = None;
        self.camera_solver.reset_to_pose(next_cam);
        self.dirty_draw = true;
        self.outgoing_events.push(CanvasEvent::CameraChanged {
            position: next_cam.position,
            target: next_cam.target,
            commit: true,
        });
    }

    fn is_non_transformable_gizmo_node(node: &TwinSceneNode) -> bool {
        if matches!(
            node.kind,
            TwinNodeKind::Panorama | TwinNodeKind::VegetationBrush
        ) {
            return true;
        }
        if matches!(
            node.extra_props.get("isInlineContainer"),
            Some(TwinPropValue::Bool(true))
        ) {
            return true;
        }
        matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s))
                if matches!(
                    s.as_str(),
                    "model-manager-v2"
                        | "piece-group"
                        | "inline-library-mesh"
                        | "inline-primitive-leaf"
                        | "model-path"
                )
        )
    }

    fn camera_euler_deg(cam: &TwinCameraDef) -> [f32; 3] {
        let pos = Vec3::from_array(cam.pose.position);
        let tgt = Vec3::from_array(cam.pose.target);
        let fwd = (tgt - pos).normalize_or(Vec3::NEG_Z);
        let stored = cam.rotation_deg;
        let stored_fwd = Quat::from_euler(
            EulerRot::YXZ,
            stored[1].to_radians(),
            stored[0].to_radians(),
            stored[2].to_radians(),
        ) * Vec3::NEG_Z;
        if stored_fwd.dot(fwd) > 0.999 {
            stored
        } else {
            let pitch_deg = fwd.y.clamp(-1.0, 1.0).asin().to_degrees();
            let yaw_deg = (-fwd.x).atan2(-fwd.z).to_degrees();
            [pitch_deg, yaw_deg, stored[2]]
        }
    }

    fn find_transformable_camera(&self, id: &str) -> Option<&TwinCameraDef> {
        let doc = self.doc.active_board.twin_scene_doc.as_ref()?;
        let cam = doc
            .cameras
            .iter()
            .find(|c| c.id == id && matches!(c.kind, TwinCameraKind::Walk | TwinCameraKind::Fps))?;
        if let Some(meta) = doc
            .nodes
            .iter()
            .find(|n| n.id.strip_prefix("__cam_meta_") == Some(cam.id.as_str()))
            && (matches!(
                meta.extra_props.get("cameraHidden"),
                Some(TwinPropValue::Bool(true))
            ) || matches!(
                meta.extra_props.get("locked"),
                Some(TwinPropValue::Bool(true))
            ))
        {
            return None;
        }
        Some(cam)
    }

    /// Returns the world-space gizmo frame for the primary selected unlocked 3D layer, v2 node, or transformable camera, if any.
    #[must_use]
    pub fn active_gizmo_frame(&self) -> Option<(String, GizmoFrame)> {
        if self.doc.mode != RenderMode::Editor
            || self.doc.active_board.view != SceneView::Scene
            || self.gizmo_mode == GizmoMode::Orbit
        {
            return None;
        }
        let primary_id = self.doc.selected_ids.first()?;
        if let Some(layer) = self
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| &l.id == primary_id && !l.hidden && !l.locked)
        {
            let paired = self.find_paired_twin_node(&layer.id);
            if paired.is_some_and(Self::is_non_transformable_gizmo_node) {
                return None;
            }
            let rot_xyz = paired.map_or(
                [
                    layer.style.rotate_x_deg,
                    layer.style.rotation_deg,
                    layer.style.rotate_y_deg,
                ],
                |n| n.rotation_deg,
            );
            return Some((
                layer.id.clone(),
                GizmoFrame::for_pose(
                    layer.center,
                    rot_xyz,
                    paired.is_some(),
                    self.doc.active_board.camera,
                    self.gizmo_space,
                ),
            ));
        }
        if let Some(node) = self
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .and_then(|doc| {
                doc.nodes.iter().find(|n| {
                    &n.id == primary_id
                        && n.visible
                        && !Self::is_non_transformable_gizmo_node(n)
                        && !matches!(n.extra_props.get("locked"), Some(TwinPropValue::Bool(true)))
                        && !matches!(
                            n.extra_props.get("isBuiltinGroup"),
                            Some(TwinPropValue::Bool(true))
                        )
                })
            })
        {
            let world_pos = self.v2_node_gizmo_origin(node);
            return Some((
                node.id.clone(),
                GizmoFrame::for_pose(
                    world_pos,
                    node.rotation_deg,
                    true,
                    self.doc.active_board.camera,
                    self.gizmo_space,
                ),
            ));
        }
        if matches!(self.gizmo_mode, GizmoMode::Translate | GizmoMode::Rotate)
            && let Some(cam) = self.find_transformable_camera(primary_id)
        {
            let eye = Vec3::from_array(self.doc.active_board.camera.position);
            let origin = Vec3::from_array(cam.pose.position);
            if eye.distance(origin) > 0.05 {
                return Some((
                    cam.id.clone(),
                    GizmoFrame::for_pose(
                        cam.pose.position,
                        Self::camera_euler_deg(cam),
                        true,
                        self.doc.active_board.camera,
                        self.gizmo_space,
                    ),
                ));
            }
        }
        None
    }

    /// Builds the `bevy_egui` 3D viewport HUD state when editing a 3D scene.
    #[must_use]
    pub fn hud_3d_state(&self) -> Option<Hud3DState> {
        if self.doc.mode != RenderMode::Editor || self.doc.active_board.view != SceneView::Scene {
            return None;
        }
        let primary = self.doc.selected_ids.first().and_then(|id| {
            self.doc
                .active_board
                .layers
                .iter()
                .find(|l| &l.id == id && !l.hidden)
        });
        let primary_v2 = if primary.is_none() {
            self.doc.selected_ids.first().and_then(|id| {
                self.doc
                    .active_board
                    .twin_scene_doc
                    .as_ref()
                    .and_then(|doc| {
                        doc.nodes.iter().find(|n| {
                            &n.id == id
                                && n.visible
                                && n.kind != TwinNodeKind::Panorama
                                && !matches!(
                                    n.extra_props.get("isBuiltinGroup"),
                                    Some(TwinPropValue::Bool(true))
                                )
                        })
                    })
            })
        } else {
            None
        };
        let primary_cam = if primary.is_none() && primary_v2.is_none() {
            self.doc
                .selected_ids
                .first()
                .and_then(|id| self.find_transformable_camera(id))
        } else {
            None
        };
        let has_unlocked_selection = primary.is_some_and(|l| !l.locked)
            || primary_v2.is_some_and(|n| {
                !matches!(n.extra_props.get("locked"), Some(TwinPropValue::Bool(true)))
            })
            || primary_cam.is_some();
        let selected_summary = primary
            .map(|l| (l.center, l.size, l.style.rotation_deg))
            .or_else(|| {
                primary_v2.map(|n| (n.position, Self::v2_node_aabb_size(n), n.rotation_deg[1]))
            })
            .or_else(|| {
                primary_cam.map(|c| {
                    let rot = Self::camera_euler_deg(c);
                    (c.pose.position, [1.0, 1.0, 1.0], rot[1])
                })
            });
        let show_axis_helper = self
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .is_none_or(|t| t.scene_settings.axis_helper);
        Some(Hud3DState {
            mode: self.gizmo_mode,
            space: self.gizmo_space,
            snap: self.gizmo_snap,
            has_unlocked_selection,
            camera: self.doc.active_board.camera,
            hovered: self.hovered_hud,
            selected_summary,
            show_axis_helper,
        })
    }

    /// Resets the primary selected unlocked 3D model's horizontal position and rotation.
    pub fn reset_selected_transform(&mut self) {
        if self.doc.mode != RenderMode::Editor || self.doc.active_board.view != SceneView::Scene {
            return;
        }
        let Some(primary_id) = self.doc.selected_ids.first().cloned() else {
            return;
        };
        if let Some(layer) = self
            .doc
            .active_board
            .layers
            .iter_mut()
            .find(|l| l.id == primary_id && !l.hidden && !l.locked)
        {
            let next_center = [0.0, (layer.size[1] * 0.5).clamp(0.0, 10_000.0), 0.0];
            let next_size = layer.size;
            layer.center = next_center;
            layer.style.rotate_x_deg = 0.0;
            layer.style.rotation_deg = 0.0;
            layer.style.rotate_y_deg = 0.0;
            self.sync_paired_twin_node_pose(&primary_id, next_center, [0.0, 0.0, 0.0]);
            self.scene_revision = self.scene_revision.wrapping_add(1);
            self.dirty_draw = true;
            self.outgoing_events
                .push(CanvasEvent::LayerTransformCommitted {
                    id: primary_id,
                    center: next_center,
                    size: next_size,
                    rotation_deg: Some(0.0),
                    rotation_euler: Some([0.0, 0.0, 0.0]),
                    label: "重置 3D 模型方位".into(),
                });
            return;
        }
        if let Some(twin_doc) = self.doc.active_board.twin_scene_doc.as_mut()
            && let Some(node) = twin_doc.nodes.iter_mut().find(|n| {
                n.id == primary_id
                    && n.visible
                    && !matches!(n.extra_props.get("locked"), Some(TwinPropValue::Bool(true)))
            })
        {
            let next_center = match node.extra_props.get("mapRegionCentroid") {
                Some(TwinPropValue::Vec3(v)) if v.iter().all(|c| c.is_finite()) => *v,
                Some(TwinPropValue::FloatList(v))
                    if v.len() >= 3 && v[..3].iter().all(|c| c.is_finite()) =>
                {
                    [v[0] as f32, v[1] as f32, v[2] as f32]
                }
                _ => [0.0, node.position[1], 0.0],
            };
            node.position = next_center;
            node.rotation_deg = [0.0, 0.0, 0.0];
            if matches!(
                node.extra_props.get("isMap3dChild"),
                Some(TwinPropValue::Bool(true))
            ) {
                node.scale = [1.0, 1.0, 1.0];
            }
            let size = Self::v2_node_aabb_size(node);
            self.scene_revision = self.scene_revision.wrapping_add(1);
            self.dirty_draw = true;
            self.outgoing_events
                .push(CanvasEvent::LayerTransformCommitted {
                    id: primary_id,
                    center: next_center,
                    size,
                    rotation_deg: Some(0.0),
                    rotation_euler: Some([0.0, 0.0, 0.0]),
                    label: "重置 3D 模型方位".into(),
                });
        }
    }

    fn hud_3d_layout(&self) -> Hud3DLayout {
        let rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(
                self.viewport_size[0].max(1.0),
                self.viewport_size[1].max(1.0),
            ),
        );
        let show_axis_helper = self
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .is_none_or(|t| t.scene_settings.axis_helper);
        Hud3DLayout::compute_with_axis_helper(rect, self.doc.active_board.camera, show_axis_helper)
    }

    /// Resolves the active [`digitaltwin_scene::TwinSceneDocument`] for either standalone
    /// `SceneView::Scene` or the active embedded `twin_scene` in `SceneView::Board`.
    #[must_use]
    pub fn active_twin_settings(&self) -> Option<&digitaltwin_scene::TwinSceneDocument> {
        if self.doc.active_board.view == SceneView::Scene {
            return self.doc.active_board.twin_scene_doc.as_ref();
        }
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(
                self.viewport_size[0].max(1.0),
                self.viewport_size[1].max(1.0),
            ),
        );
        find_embedded_twin(&self.doc, vp_rect, self.last_transform)
            .and_then(|(_, twin, _)| twin.twin_scene_doc.as_ref())
    }

    /// Evaluates whether Light-3D fallback mode is active for the active 3D scene or embedded twin.
    #[must_use]
    pub fn active_light3d_state(&self, software_rasterizer: bool) -> bool {
        let scan = scan_board_gis_and_fx(&self.doc.active_board, software_rasterizer);
        scan.light3d_active
    }

    /// Returns `true` when the active 3D scene contains continuous visual motion
    /// (weather, volumetric clouds, birds, day/night clock, animated water/FX, auto-rotate).
    #[must_use]
    pub fn has_continuous_scene_motion(&self) -> bool {
        let Some(twin) = self.active_twin_settings() else {
            return false;
        };
        if !matches!(
            twin.scene_settings.day_night.mode,
            digitaltwin_scene::TwinDayNightMode::Manual
        ) {
            return true;
        }
        let active_precip = match twin.sky.weather.weather_type {
            digitaltwin_scene::TwinWeatherKind::None => false,
            digitaltwin_scene::TwinWeatherKind::Rain => twin.sky.weather.rain_intensity > 0.001,
            digitaltwin_scene::TwinWeatherKind::Snow => twin.sky.weather.snow_intensity > 0.001,
        };
        if twin.sky.clouds.enabled || twin.sky.birds.enabled || active_precip {
            return true;
        }
        if twin.cameras.iter().any(|cam| cam.auto_rotate.enabled) {
            return true;
        }
        if twin
            .materials
            .iter()
            .any(|mat| matches!(mat.kind, TwinMaterialKind::Water) || mat.water.is_some())
        {
            return true;
        }
        twin.nodes.iter().any(|n| {
            n.visible
                && matches!(
                    n.kind,
                    TwinNodeKind::Water
                        | TwinNodeKind::ShallowWater
                        | TwinNodeKind::Flyline
                        | TwinNodeKind::Fence
                        | TwinNodeKind::Pipeline
                        | TwinNodeKind::Streamer
                        | TwinNodeKind::VideoFusion
                        | TwinNodeKind::PathAnimation
                        | TwinNodeKind::LayerAnimation
                        | TwinNodeKind::ExplodeAnimation
                        | TwinNodeKind::CarouselAnimation
                        | TwinNodeKind::ParticleSystem
                        | TwinNodeKind::VolumetricCloud
                )
        })
    }

    /// Returns `true` when this surface requires continuous full-rate rendering rather than
    /// low-power reactive idle redraws.
    #[must_use]
    pub fn has_active_frame_activity(&self, now_ms: f64) -> bool {
        if self.dirty_draw
            || !self.pending_images.is_empty()
            || !self.pending_binary_assets.is_empty()
            || self.asset_decode_summary.loading > 0
            || self.fly_to.is_some()
            || self.gesture.is_some()
            || self.chart_gesture.is_some()
            || self.camera_stepped_this_tick
            || self.tween_active_until_ms > now_ms
            || !self.outgoing_events.is_empty()
            || !self.pending_fx_clicks.is_empty()
            || !self.input_keys.pressed.is_empty()
            || !self.input_keys.just_pressed.is_empty()
            || self.pending_look_delta[0] != 0.0
            || self.pending_look_delta[1] != 0.0
            || self.pending_scene_wheel_commit_sec.is_some()
            || self.pending_embedded_wheel_commit.is_some()
            || self.camera_solver.has_active_inertia()
            || self.camera_solver.transition.is_some()
            || self
                .embedded_solvers
                .values()
                .any(|s| s.has_active_inertia() || s.transition.is_some())
            || self.charts.values().any(|c| c.is_animated())
            || self.chart_interactions.values().any(|i| i.is_animating())
            || self.media_runtimes.values().any(|m| m.playing)
            || self.doc.transition.is_some()
        {
            return true;
        }
        self.has_continuous_scene_motion()
    }

    /// Builds an extended `DTEV` `TelemetryUpdated` event from the current document and frame metrics.
    #[must_use]
    pub fn build_telemetry_updated_event(&self, input: &FrameTelemetryInput) -> CanvasEvent {
        let (visible_layers, total_layers) = self.count_layers();
        let fps = input
            .fps_override
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(self.current_fps);

        let mut scan = scan_board_gis_and_fx(&self.doc.active_board, input.software_rasterizer);
        if let Some(fore) = &self.doc.foreboard {
            let f_scan = scan_board_gis_and_fx(fore, input.software_rasterizer);
            scan.max_origin_distance_m =
                scan.max_origin_distance_m.max(f_scan.max_origin_distance_m);
            scan.mercator_clamped |= f_scan.mercator_clamped;
            scan.prepass_active &= f_scan.prepass_active;
            scan.high_cost_fx_count = scan.high_cost_fx_count.max(f_scan.high_cost_fx_count);
            scan.light3d_active |= f_scan.light3d_active;
        }
        if let Some(back) = &self.doc.backboard {
            let b_scan = scan_board_gis_and_fx(back, input.software_rasterizer);
            scan.max_origin_distance_m =
                scan.max_origin_distance_m.max(b_scan.max_origin_distance_m);
            scan.mercator_clamped |= b_scan.mercator_clamped;
            scan.prepass_active &= b_scan.prepass_active;
            scan.high_cost_fx_count = scan.high_cost_fx_count.max(b_scan.high_cost_fx_count);
            scan.light3d_active |= b_scan.light3d_active;
        }

        let mut max_texture_px = input.max_texture_px;
        let mut extra_tex_bytes: usize = 0;
        for (key, (_, size)) in &self.textures {
            if matches!(
                key.as_str(),
                BUILTIN_VEHICLE_POPUP_BG_URI
                    | BUILTIN_VEHICLE_POPUP_BG_ALIAS
                    | "/kits/whaletwin/assets/vehicle-popup-bg.png"
                    | BUILTIN_VEHICLE_POPUP_ICON_URI
                    | BUILTIN_VEHICLE_POPUP_ICON_ALIAS
                    | "/kits/whaletwin/assets/vehicle-popup-icon.png"
            ) {
                continue;
            }
            let w = size[0].max(0.0).round() as u32;
            let h = size[1].max(0.0).round() as u32;
            max_texture_px = max_texture_px.max(w).max(h);
            extra_tex_bytes = extra_tex_bytes.saturating_add((w as usize) * (h as usize) * 4);
        }
        for (w, h, rgba) in self.pending_images.values() {
            max_texture_px = max_texture_px.max(*w).max(*h);
            extra_tex_bytes = extra_tex_bytes.saturating_add(rgba.len());
        }
        let memory_mb = input.memory_mb + (extra_tex_bytes as f32 / (1024.0 * 1024.0));
        let light3d_active = input.light3d_active || scan.light3d_active;
        let prepass_active = input.prepass_active_override.unwrap_or(scan.prepass_active);

        let mut warning_codes = Vec::new();
        let mut warnings = Vec::new();
        if input.draw_calls > TELEMETRY_MAX_DRAW_CALLS {
            warning_codes.push(TelemetryWarningCode::DrawCallsExceeded);
            warnings.push(format!(
                "DrawCall 数量过高 ({} > {TELEMETRY_MAX_DRAW_CALLS})，建议合并静态网格或启用实例化",
                input.draw_calls
            ));
        }
        if input.vertices > TELEMETRY_MAX_VERTICES {
            warning_codes.push(TelemetryWarningCode::VerticesExceeded);
            warnings.push(format!(
                "顶点面数过高 ({} > {TELEMETRY_MAX_VERTICES})，建议精简模型或开启 LOD",
                input.vertices
            ));
        }
        if max_texture_px > TELEMETRY_MAX_TEXTURE_PX {
            warning_codes.push(TelemetryWarningCode::TextureSizeExceeded);
            warnings.push(format!(
                "存在超限贴图尺寸 ({max_texture_px}px > {TELEMETRY_MAX_TEXTURE_PX}px)，建议使用 <= 1024px 贴图"
            ));
        }
        if !input.idle_throttled && fps > 0.0 && fps < TELEMETRY_MIN_FPS {
            warning_codes.push(TelemetryWarningCode::LowFps);
            warnings.push(format!(
                "实时帧率偏低 ({fps:.1} FPS < {TELEMETRY_MIN_FPS:.0} FPS)"
            ));
        }
        if f64::from(scan.max_origin_distance_m) > ENU_ORIGIN_WARN_DISTANCE_M {
            warning_codes.push(TelemetryWarningCode::OriginDistanceExceeded);
            warnings.push(format!(
                "场景节点距 ENU 原点过远 ({:.1}m > {ENU_ORIGIN_WARN_DISTANCE_M:.0}m)，可能引发浮点精度抖动",
                scan.max_origin_distance_m
            ));
        }
        if scan.mercator_clamped {
            warning_codes.push(TelemetryWarningCode::MercatorClamped);
            warnings.push("Web Mercator 纬度超出 ±85° 安全范围，已自动钳位".to_owned());
        }
        if !prepass_active {
            warning_codes.push(TelemetryWarningCode::PrepassDisabled);
            warnings.push(
                "PrePass 渲染管线已关闭，已回退为 Forward 管线（部分后期效果受限）".to_owned(),
            );
        }
        if light3d_active {
            warning_codes.push(TelemetryWarningCode::Light3dActive);
            warnings.push("当前处于轻 3D（Light-3D）性能回退模式".to_owned());
        }
        if input.software_rasterizer {
            warning_codes.push(TelemetryWarningCode::SoftwareRasterizer);
            warnings.push(
                "检测到软件光栅化器（如 SwiftShader/llvmpipe），3D 性能可能明显下降".to_owned(),
            );
        }

        CanvasEvent::TelemetryUpdated {
            fps,
            visible_layers,
            total_layers,
            draw_calls: input.draw_calls,
            vertices: input.vertices,
            max_texture_px,
            gpu_tier: if input.gpu_tier.is_empty() {
                "unknown".to_owned()
            } else {
                input.gpu_tier.clone()
            },
            light3d_active,
            origin_distance_m: scan.max_origin_distance_m,
            mercator_clamped: scan.mercator_clamped,
            memory_mb,
            warnings,
            warning_codes,
            prepass_active,
            high_cost_fx_count: scan.high_cost_fx_count,
        }
    }

    /// Returns `true` when the 500ms `TelemetryUpdated` emission interval has elapsed.
    #[inline]
    #[must_use]
    pub fn should_emit_telemetry(&self, now_ms: f64) -> bool {
        now_ms - self.last_telemetry_ms >= 500.0 || now_ms < self.last_telemetry_ms
    }

    /// Advances animations, carousel transitions, and rolling FPS telemetry.
    pub fn step_frame(&mut self, now_ms: f64) {
        self.step_frame_with_telemetry(now_ms, FrameTelemetryInput::default());
    }

    /// Advances animations, carousel transitions, and emits extended `DTEV` `TelemetryUpdated` telemetry.
    pub fn step_frame_with_telemetry(&mut self, now_ms: f64, input: FrameTelemetryInput) {
        let dt_sec = ((now_ms - self.last_tick_ms) / 1000.0).clamp(0.0, 0.25) as f32;
        self.last_tick_ms = now_ms;

        if let Some(trans) = &mut self.doc.transition {
            trans.elapsed_sec += dt_sec;
            self.dirty_draw = true;
            if trans.elapsed_sec >= trans.duration_sec {
                self.doc.transition = None;
            }
        }

        // Animated widgets / charts keep rendering smoothly.
        if self.has_animations() {
            self.dirty_draw = true;
        }

        self.fps_frames += 1;
        let window_ms = now_ms - self.fps_window_start_ms;
        if window_ms >= 500.0 {
            self.current_fps = ((f64::from(self.fps_frames) * 1000.0) / window_ms).round() as f32;
            self.fps_frames = 0;
            self.fps_window_start_ms = now_ms;
        }
        if let Some(fps_val) = input.fps_override
            && fps_val.is_finite()
            && fps_val > 0.0
        {
            self.current_fps = fps_val;
        }

        if !self.camera_stepped_this_tick {
            self.step_camera_frame(dt_sec, self.viewport_size);
        }
        self.camera_stepped_this_tick = false;

        if self.should_emit_telemetry(now_ms) {
            self.last_telemetry_ms = now_ms;
            let event = self.build_telemetry_updated_event(&input);
            self.outgoing_events.push(event);
        }
    }

    /// Resolves active [`CameraProjectionParams`] for `viewport_wh` (either standalone `SceneView::Scene`
    /// or the active embedded `3d-whaletwin*` viewport in `SceneView::Board`).
    #[must_use]
    pub fn active_projection_params(&self, viewport_wh: [f32; 2]) -> CameraProjectionParams {
        if self.doc.active_board.view == SceneView::Scene {
            let active_cam = resolve_active_camera(
                self.doc.active_board.twin_scene_doc.as_ref(),
                self.active_camera_id
                    .as_deref()
                    .or(self.camera_solver.active_camera_id.as_deref()),
            );
            let dist = Vec3::from_array(self.doc.active_board.camera.position)
                .distance(Vec3::from_array(self.doc.active_board.camera.target))
                .max(1.0);
            let mut params = resolve_projection_params(
                active_cam,
                self.camera_solver.transition.as_ref(),
                dist,
                viewport_wh,
            );
            if self.camera_solver.transition.is_none() {
                if let Some(fov) = self.camera_solver.fov_override_deg() {
                    params.fov_deg = fov;
                } else if (self.camera_solver.projection.fov_deg - params.fov_deg).abs() > 1e-4
                    && active_cam.is_some_and(|c| c.wheel_fov || c.initial_preset_id.is_some())
                {
                    params.fov_deg = self.camera_solver.projection.fov_deg;
                }
                if let Some(ow) = self.camera_solver.ortho_width_override() {
                    params.ortho_width = ow;
                }
            }
            if self.light3d_active
                && self.doc.mode != RenderMode::Editor
                && let Some((_, Some((_, Some(snap_fov))))) = resolve_active_light3d_snapshot(
                    self.doc.active_board.twin_scene_doc.as_ref(),
                    self.active_camera_id
                        .as_deref()
                        .or(self.camera_solver.active_camera_id.as_deref()),
                )
            {
                params.fov_deg = snap_fov;
            }
            return params;
        }
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(viewport_wh[0].max(1.0), viewport_wh[1].max(1.0)),
        );
        if let Some((layer, twin_board, sub_rect)) =
            find_embedded_twin(&self.doc, vp_rect, self.last_transform)
        {
            return self.embedded_projection_params(
                &layer.id,
                twin_board,
                [sub_rect.width(), sub_rect.height()],
            );
        }
        CameraProjectionParams {
            aspect: (viewport_wh[0].max(1.0) / viewport_wh[1].max(1.0)).clamp(0.05, 50.0),
            ..CameraProjectionParams::default()
        }
    }

    fn embedded_projection_params(
        &self,
        layer_id: &str,
        twin_board: &BoardLayerStack,
        sub_wh: [f32; 2],
    ) -> CameraProjectionParams {
        let solver = self.embedded_solvers.get(layer_id);
        let active_cam = resolve_active_camera(
            twin_board.twin_scene_doc.as_ref(),
            solver
                .and_then(|s| s.active_camera_id.as_deref())
                .or(self.active_camera_id.as_deref()),
        );
        let dist = Vec3::from_array(twin_board.camera.position)
            .distance(Vec3::from_array(twin_board.camera.target))
            .max(1.0);
        let mut params = resolve_projection_params(
            active_cam,
            solver.and_then(|s| s.transition.as_ref()),
            dist,
            sub_wh,
        );
        if let Some(s) = solver
            && s.transition.is_none()
        {
            if let Some(fov) = s.fov_override_deg() {
                params.fov_deg = fov;
            } else if active_cam.is_some_and(|c| c.wheel_fov || c.initial_preset_id.is_some()) {
                params.fov_deg = s.projection.fov_deg;
            }
            if let Some(ow) = s.ortho_width_override() {
                params.ortho_width = ow;
            }
        }
        if self.light3d_active
            && let Some((_, Some((_, Some(snap_fov))))) = resolve_active_light3d_snapshot(
                twin_board.twin_scene_doc.as_ref(),
                solver
                    .and_then(|s| s.active_camera_id.as_deref())
                    .or(self.active_camera_id.as_deref()),
            )
        {
            params.fov_deg = snap_fov;
        }
        params
    }

    /// Returns the active third-person avatar rig state for the primary visible 3D viewport, if any.
    #[must_use]
    pub fn active_avatar_rig(&self) -> Option<AvatarRigState> {
        if self.doc.active_board.view == SceneView::Scene {
            let active_cam = resolve_active_camera(
                self.doc.active_board.twin_scene_doc.as_ref(),
                self.active_camera_id
                    .as_deref()
                    .or(self.camera_solver.active_camera_id.as_deref()),
            )?;
            let use_cesium = self
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .is_some_and(|t| t.scene_settings.use_cesium_camera);
            if use_cesium || active_cam.kind != TwinCameraKind::ThirdPerson {
                return None;
            }
            return self.camera_solver.avatar;
        }
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(
                self.viewport_size[0].max(1.0),
                self.viewport_size[1].max(1.0),
            ),
        );
        let (layer, twin_board, _) = find_embedded_twin(&self.doc, vp_rect, self.last_transform)?;
        let solver = self.embedded_solvers.get(&layer.id)?;
        let active_cam = resolve_active_camera(
            twin_board.twin_scene_doc.as_ref(),
            solver.active_camera_id.as_deref(),
        )?;
        let use_cesium = twin_board
            .twin_scene_doc
            .as_ref()
            .is_some_and(|t| t.scene_settings.use_cesium_camera);
        if use_cesium || active_cam.kind != TwinCameraKind::ThirdPerson {
            return None;
        }
        solver.avatar
    }

    /// Returns `(board, active_camera_override_id, is_3d_editor_mode)` for the active 3D scene
    /// (either full-screen `SceneView::Scene` or an embedded `3d-whaletwin` widget).
    #[must_use]
    pub fn active_3d_board_and_camera_context(
        &self,
    ) -> Option<(&BoardLayerStack, Option<&str>, bool)> {
        if self.doc.active_board.view == SceneView::Scene {
            return Some((
                &self.doc.active_board,
                self.active_camera_id
                    .as_deref()
                    .or(self.camera_solver.active_camera_id.as_deref()),
                self.doc.mode == RenderMode::Editor,
            ));
        }
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(
                self.viewport_size[0].max(1.0),
                self.viewport_size[1].max(1.0),
            ),
        );
        let (layer, twin_board, _) = find_embedded_twin(&self.doc, vp_rect, self.last_transform)?;
        let override_id = self
            .embedded_solvers
            .get(&layer.id)
            .and_then(|s| s.active_camera_id.as_deref());
        Some((twin_board, override_id, false))
    }

    /// Advances active 3D camera simulation (all 6 modes, fly-to transitions, and avatar kinematics)
    /// and queues `DTEV` camera/patrol/preset events. Safe to call before `sync_slot_3d_with_context` in the same frame.
    pub fn step_camera_frame(&mut self, dt_sec: f32, viewport_wh: [f32; 2]) {
        self.camera_stepped_this_tick = true;
        let user_interacting = matches!(
            self.gesture,
            Some(
                Gesture::Orbit3D { .. }
                    | Gesture::Pan3D { .. }
                    | Gesture::EmbeddedOrbit3D { .. }
                    | Gesture::EmbeddedPan3D { .. }
            )
        );
        let pressed_codes: Vec<String> = self.input_keys.pressed.iter().cloned().collect();
        let just_codes: Vec<String> = self.input_keys.just_pressed.iter().cloned().collect();
        self.input_keys.just_pressed.clear();
        let look_delta = std::mem::take(&mut self.pending_look_delta);

        if self.doc.active_board.view == SceneView::Scene {
            let arrow_key_control = resolve_active_camera(
                self.doc.active_board.twin_scene_doc.as_ref(),
                self.active_camera_id
                    .as_deref()
                    .or(self.camera_solver.active_camera_id.as_deref()),
            )
            .is_none_or(|c| c.arrow_key_control);
            let mut input = CameraInputSnapshot::from_key_sets(
                pressed_codes.iter().map(String::as_str),
                just_codes.iter().map(String::as_str),
                dt_sec,
                arrow_key_control,
                self.input_keys.pointer_locked,
            );
            input.orbit_delta = look_delta;
            input.user_interacting = user_interacting;
            let prev_avatar = self.camera_solver.avatar;
            let terrain_colliders = &self.terrain_colliders;
            let mut out = self.camera_solver.step_with_ground_sampler(
                &self.doc.active_board,
                &input,
                viewport_wh,
                |wx, wz| {
                    let mut best_y: Option<f32> = None;
                    for collider in terrain_colliders {
                        if let Some(wy) = collider.sample_world_height(wx, wz, false) {
                            best_y = Some(best_y.map_or(wy, |prev| prev.max(wy)));
                        }
                    }
                    best_y
                },
            );
            if self.light3d_active
                && self.doc.mode != RenderMode::Editor
                && let Some((_, snap_view)) = resolve_active_light3d_snapshot(
                    self.doc.active_board.twin_scene_doc.as_ref(),
                    self.active_camera_id
                        .as_deref()
                        .or(self.camera_solver.active_camera_id.as_deref()),
                )
            {
                let lock_pose = snap_view
                    .map(|(snap_pose, _)| snap_pose)
                    .unwrap_or(self.doc.active_board.camera);
                self.camera_solver.transition = None;
                self.camera_solver.reset_to_pose(lock_pose);
                out.pose = lock_pose;
            }
            if self.doc.active_board.camera != out.pose || prev_avatar != out.avatar {
                self.doc.active_board.camera = out.pose;
                self.dirty_draw = true;
            }
            self.sync_legacy_fly_to_from_solver();
            self.push_solver_events(out.events);
            if let Some(rem) = self.pending_scene_wheel_commit_sec.as_mut() {
                *rem -= dt_sec.max(0.0);
                if *rem <= 0.0 && !self.camera_solver.has_active_inertia() {
                    self.pending_scene_wheel_commit_sec = None;
                    self.outgoing_events.push(CanvasEvent::CameraChanged {
                        position: self.doc.active_board.camera.position,
                        target: self.doc.active_board.camera.target,
                        commit: true,
                    });
                }
            }
            return;
        }

        // Embedded `3d-whaletwin*` sub-viewport in `SceneView::Board`.
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(viewport_wh[0].max(1.0), viewport_wh[1].max(1.0)),
        );
        let embedded_target = find_embedded_twin(&self.doc, vp_rect, self.last_transform)
            .map(|(l, _, r)| (l.id.clone(), [r.width(), r.height()]));
        if let Some((layer_id, sub_wh)) =
            embedded_target.as_ref().map(|(id, wh)| (id.as_str(), *wh))
        {
            let mut emitted_events = Vec::new();
            let mut changed = false;
            if let Some(board) = Self::find_embedded_board_in_doc(&self.doc, layer_id) {
                let solver = self
                    .embedded_solvers
                    .entry(layer_id.to_owned())
                    .or_insert_with(|| CameraSolverState::new(board.camera));
                let arrow_key_control = resolve_active_camera(
                    board.twin_scene_doc.as_ref(),
                    solver.active_camera_id.as_deref(),
                )
                .is_none_or(|c| c.arrow_key_control);
                let mut input = CameraInputSnapshot::from_key_sets(
                    pressed_codes.iter().map(String::as_str),
                    just_codes.iter().map(String::as_str),
                    dt_sec,
                    arrow_key_control,
                    self.input_keys.pointer_locked,
                );
                input.orbit_delta = look_delta;
                input.user_interacting = user_interacting;
                let prev_avatar = solver.avatar;
                let mut out = solver.step(board, &input, sub_wh);
                if self.light3d_active
                    && self.doc.mode != RenderMode::Editor
                    && let Some((_, snap_view)) = resolve_active_light3d_snapshot(
                        board.twin_scene_doc.as_ref(),
                        solver
                            .active_camera_id
                            .as_deref()
                            .or(self.active_camera_id.as_deref()),
                    )
                {
                    let lock_pose = snap_view
                        .map(|(snap_pose, _)| snap_pose)
                        .unwrap_or(board.camera);
                    solver.transition = None;
                    solver.reset_to_pose(lock_pose);
                    out.pose = lock_pose;
                }
                if board.camera != out.pose || prev_avatar != out.avatar {
                    changed = true;
                }
                let next_pose = out.pose;
                emitted_events = out.events;
                if changed && let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
                    board_mut.camera = next_pose;
                }
            }
            if changed {
                self.dirty_draw = true;
            }
            self.sync_legacy_fly_to_from_embedded(layer_id);
            self.push_solver_events(emitted_events);
        }
        if let Some((pending_id, mut rem)) = self.pending_embedded_wheel_commit.take() {
            rem -= dt_sec.max(0.0);
            let active_same = embedded_target
                .as_ref()
                .is_some_and(|(eid, _)| eid == &pending_id);
            let inertia_active = active_same
                && self
                    .embedded_solvers
                    .get(&pending_id)
                    .is_some_and(CameraSolverState::has_active_inertia);
            if rem <= 0.0 && !inertia_active {
                if let Some(board) = self.find_embedded_board(&pending_id) {
                    self.outgoing_events.push(CanvasEvent::CameraChanged {
                        position: board.camera.position,
                        target: board.camera.target,
                        commit: true,
                    });
                }
            } else {
                self.pending_embedded_wheel_commit = Some((pending_id, rem));
            }
        }
    }

    fn sync_legacy_fly_to_from_solver(&mut self) {
        self.fly_to = self
            .camera_solver
            .transition
            .as_ref()
            .map(|t| CameraFlyToState {
                camera_id: t.camera_id.clone(),
                preset_id: t.preset_id.clone(),
                embedded_layer_id: t.embedded_layer_id.clone(),
                start_pose: t.start_pose,
                target_pose: t.target_pose,
                duration_sec: t.duration_sec,
                elapsed_sec: t.elapsed_sec,
            });
    }

    fn sync_legacy_fly_to_from_embedded(&mut self, layer_id: &str) {
        self.fly_to = self
            .embedded_solvers
            .get(layer_id)
            .and_then(|s| s.transition.as_ref())
            .map(|t| CameraFlyToState {
                camera_id: t.camera_id.clone(),
                preset_id: t.preset_id.clone(),
                embedded_layer_id: t.embedded_layer_id.clone(),
                start_pose: t.start_pose,
                target_pose: t.target_pose,
                duration_sec: t.duration_sec,
                elapsed_sec: t.elapsed_sec,
            });
    }

    fn push_solver_events(&mut self, events: Vec<CameraSolverEvent>) {
        for ev in events {
            match ev {
                CameraSolverEvent::CameraChanged {
                    position,
                    target,
                    commit,
                } => self.outgoing_events.push(CanvasEvent::CameraChanged {
                    position,
                    target,
                    commit,
                }),
                CameraSolverEvent::PresetViewReached {
                    camera_id,
                    preset_id,
                } => self.outgoing_events.push(CanvasEvent::PresetViewReached {
                    camera_id,
                    preset_id,
                }),
                CameraSolverEvent::WalkPatrolFinished { camera_id } => self
                    .outgoing_events
                    .push(CanvasEvent::WalkPatrolFinished { camera_id }),
                CameraSolverEvent::PointerLockChanged { camera_id, locked } => self
                    .outgoing_events
                    .push(CanvasEvent::PointerLockChanged { camera_id, locked }),
            }
        }
    }

    /// Records viewport size and emits `ViewportChanged` when changed.
    pub fn sync_viewport_size(&mut self, width: f32, height: f32) {
        let w = width.max(1.0);
        let h = height.max(1.0);
        if (self.viewport_size[0] - w).abs() > 0.5 || (self.viewport_size[1] - h).abs() > 0.5 {
            self.viewport_size = [w, h];
            self.chart_hit_synced_pos = None;
            self.marker_label_hits.clear();
            self.marker_billboards = None;
            self.dirty_draw = true;
        }
        self.recompute_transform(false);
    }

    /// Handles pointer down in logical viewport pixels.
    pub fn pointer_down(
        &mut self,
        x: f32,
        y: f32,
        button: u8,
        shift: bool,
        ctrl: bool,
        space: bool,
    ) {
        if self
            .chart_hit_synced_pos
            .is_some_and(|p| (p[0] - x).abs() >= 0.5 || (p[1] - y).abs() >= 0.5)
        {
            self.chart_hit_synced_pos = None;
        }
        if button == 0
            && let Some(hit) = self.popup_close_hit_rects.iter().find(|entry| {
                x >= entry.rect[0] && x <= entry.rect[2] && y >= entry.rect[1] && y <= entry.rect[3]
            })
        {
            self.pointer_pos = Some([x, y]);
            self.armed_popup_close = Some((
                hit.scope_key.clone(),
                hit.node_id.clone(),
                hit.item_key.clone(),
                [x, y],
            ));
            self.dirty_draw = true;
            return;
        }
        self.armed_popup_close = None;
        self.editor_outline_map_click = None;
        if button == 0 {
            self.primary_pointer_down = true;
        }
        self.pointer_pos = Some([x, y]);
        self.last_pointer_pos = Some([x, y]);
        self.dirty_draw = true;

        if self.doc.active_board.view == SceneView::Scene {
            if self.doc.mode != RenderMode::Editor
                && button == 0
                && let Some((hit_id, _, _)) = self.runtime_layer_hit(x, y)
            {
                let hit_id = hit_id.to_owned();
                self.clicked_this_frame = true;
                self.runtime_press = Some((hit_id, [x, y]));
                return;
            }
            self.pointer_down_3d(x, y, button, shift, ctrl, space);
            return;
        }

        if self.doc.mode != RenderMode::Editor {
            if let Some((layer_id, sub_rect)) = self.interactive_embedded_at(x, y) {
                if button == 0 {
                    self.embedded.active_layer_id = Some(layer_id.clone());
                    self.gesture = Some(Gesture::EmbeddedOrbit3D {
                        layer_id,
                        sub_rect,
                        last_pointer: [x, y],
                        moved: false,
                    });
                    self.runtime_press = None;
                    return;
                }
                if button == 1 || button == 2 {
                    self.embedded.active_layer_id = Some(layer_id.clone());
                    self.gesture = Some(Gesture::EmbeddedPan3D {
                        layer_id,
                        sub_rect,
                        last_pointer: [x, y],
                        moved: false,
                        button,
                    });
                    self.runtime_press = None;
                    return;
                }
            }
            #[cfg(feature = "map2d")]
            if button == 2
                && let Some(map_id) = self.map2d_layer_hit(x, y)
            {
                let now_sec = (self.last_tick_ms - self.started_at_ms).max(0.0) / 1000.0;
                if self.map2d.drill_back_on_right_click(&map_id, now_sec) {
                    self.dirty_draw = true;
                }
                return;
            }
            if button == 0 {
                // Check 2D map pan/click BEFORE setting `clicked_this_frame` so pan drags never fire a spurious click.
                if let Some(map_id) = self.map2d_layer_hit(x, y) {
                    self.gesture = Some(Gesture::Map2dPan {
                        layer_id: map_id,
                        start_pointer: [x, y],
                        last_pointer: [x, y],
                        dragged: false,
                    });
                    self.runtime_press = None;
                    return;
                }
                self.clicked_this_frame = true;
                // 媒体拖拽漫游（allow_zoom）：按住平移图片视口
                if let Some(id) = self.media_zoom_hit(x, y) {
                    let start_pan = self
                        .media_views
                        .get(&id)
                        .map(|v| [v.pan_x, v.pan_y])
                        .unwrap_or([0.0, 0.0]);
                    self.gesture = Some(Gesture::MediaPan {
                        layer_id: id,
                        start_pointer: [x, y],
                        start_pan,
                    });
                    self.runtime_press = None;
                    return;
                }
                let navigator = self.runtime_layer_hit(x, y).and_then(|(id, rect, point)| {
                    let chart = self.charts.get(id)?;
                    digitaltwin_charts::paint::navigator_hit(chart, rect, point).then(|| {
                        let orbit = matches!(
                            chart.layout,
                            digitaltwin_charts::ChartLayout::Columns3d
                                | digitaltwin_charts::ChartLayout::StackedColumns3d
                        );
                        (id.to_owned(), orbit)
                    })
                });
                if let Some((layer, orbit)) = navigator {
                    self.runtime_press = orbit.then(|| (layer.clone(), [x, y]));
                    self.chart_gesture = Some(ChartGesture {
                        layer,
                        origin: pos2(x, y),
                        released: false,
                    });
                    return;
                }
                self.runtime_press = self
                    .runtime_layer_at(x, y)
                    .map(|id| (id.to_owned(), [x, y]));
                if matches!(
                    self.doc.active_board.settings.display_mode,
                    DisplayMode::Cover | DisplayMode::Original
                ) {
                    self.gesture = Some(Gesture::PanCanvas {
                        start_pointer: [x, y],
                        start_pan: self.doc.pan_offset,
                    });
                }
            }
            return;
        }

        if space {
            if button == 0 {
                self.editor_last_click = None;
                self.overlay.hovered_drag_bar_id = None;
                self.gesture = Some(Gesture::PanCanvas {
                    start_pointer: [x, y],
                    start_pan: self.doc.pan_offset,
                });
            }
            return;
        }

        let transform = self.recompute_transform(false);
        let bw = self.doc.active_board.settings.width_px;
        let bh = self.doc.active_board.settings.height_px;
        let board_pt = transform.viewport_to_board_point(x, y);

        if let Some(edit_id) = self.map2d_editing_layer_id.clone()
            && self.editing_map2d_contains(&edit_id, x, y, transform)
        {
            if button == 2 {
                #[cfg(feature = "map2d")]
                {
                    let now_sec = (self.last_tick_ms - self.started_at_ms).max(0.0) / 1000.0;
                    if self.map2d.drill_back_on_right_click(&edit_id, now_sec) {
                        self.dirty_draw = true;
                    }
                }
                return;
            }
            if button == 0 {
                // Defer click/double-click emission until pointer_up if pointer didn't drag (> 4px).
                self.gesture = Some(Gesture::Map2dPan {
                    layer_id: edit_id,
                    start_pointer: [x, y],
                    last_pointer: [x, y],
                    dragged: false,
                });
                return;
            }
        }

        if button == 2 {
            self.editor_last_click = None;
            let hit = hit_test_editor_2d_layers(&self.doc.active_board.layers, board_pt, bw, bh)
                .map(|idx| self.doc.active_board.layers[idx].id.clone())
                .or_else(|| self.hit_test_whaletwin_drag_bar(x, y, &transform));
            if let Some(ref hit_id) = hit {
                let already_covered = self.doc.selected_ids.iter().any(|sel_id| {
                    sel_id == hit_id
                        || collect_descendant_ids(&self.doc.active_board.layers, sel_id)
                            .iter()
                            .any(|d| d == hit_id)
                });
                if !already_covered {
                    let next_id = self
                        .doc
                        .active_board
                        .layers
                        .iter()
                        .find(|l| &l.id == hit_id)
                        .filter(|l| has_parent_hierarchy(&self.doc.active_board.layers, l))
                        .map(|_| topmost_ancestor_id(&self.doc.active_board.layers, hit_id))
                        .unwrap_or_else(|| hit_id.clone());
                    self.doc.selected_ids = vec![next_id];
                    self.outgoing_events.push(CanvasEvent::SelectionChanged {
                        ids: self.doc.selected_ids.clone(),
                    });
                }
            } else if !self.doc.selected_ids.is_empty() {
                self.doc.selected_ids.clear();
                self.outgoing_events
                    .push(CanvasEvent::SelectionChanged { ids: Vec::new() });
            }
            self.outgoing_events.push(CanvasEvent::ContextMenu {
                client_x: x,
                client_y: y,
                layer_id: hit,
            });
            return;
        }

        if button == 1 {
            if let Some((layer_id, sub_rect)) = self
                .editor_selected_embedded_at(x, y)
                .or_else(|| self.editor_embedded_body_at(x, y))
            {
                self.editor_last_click = None;
                self.embedded.active_layer_id = Some(layer_id.clone());
                self.gesture = Some(Gesture::EmbeddedPan3D {
                    layer_id,
                    sub_rect,
                    last_pointer: [x, y],
                    moved: false,
                    button: 1,
                });
            }
            return;
        }

        if button != 0 {
            return;
        }

        // Alt + Left-drag on an embedded `鲸孪生` viewport in 2D Editor mode orbits its 3D camera directly.
        if self.is_alt_pressed()
            && let Some((layer_id, sub_rect)) = self.editor_embedded_at(x, y)
        {
            self.editor_last_click = None;
            self.embedded.active_layer_id = Some(layer_id.clone());
            self.gesture = Some(Gesture::EmbeddedOrbit3D {
                layer_id,
                sub_rect,
                last_pointer: [x, y],
                moved: false,
            });
            return;
        }

        // 1. Check 8 resize handles on a single unlocked, interactive selection.
        if self.doc.selected_ids.len() == 1
            && let Some(sel) = self
                .doc
                .active_board
                .layers
                .iter()
                .find(|l| l.id == self.doc.selected_ids[0])
            && !digitaltwin_scene::is_layer_effectively_hidden(sel, &self.doc.active_board.layers)
            && !sel.locked
            && !sel.widget_config.mouse_through
        {
            let rect = layer_rect_on_board(sel, bw, bh);
            if let Some(handle) =
                hit_test_resize_handle(rect, sel.style.rotation_deg, [x, y], transform, 8.0)
            {
                self.editor_last_click = None;
                self.overlay.active_handle = Some(handle);
                self.gesture = Some(Gesture::Resize2D {
                    id: sel.id.clone(),
                    handle,
                    start_pointer: [x, y],
                    start_rect: rect,
                    orig_y: sel.center[1],
                    orig_size_y: sel.size[1],
                    moved: false,
                });
                return;
            }
        }

        // 1b. Top drag handle bar for hovered or selected `whaletwin` layers.
        if let Some(bar_id) = self.hit_test_whaletwin_drag_bar(x, y, &transform) {
            self.editor_last_click = None;
            if ctrl || shift {
                if let Some(pos) = self.doc.selected_ids.iter().position(|id| id == &bar_id) {
                    self.doc.selected_ids.remove(pos);
                } else {
                    self.doc.selected_ids.push(bar_id.clone());
                }
                self.outgoing_events.push(CanvasEvent::SelectionChanged {
                    ids: self.doc.selected_ids.clone(),
                });
            } else if !self.doc.selected_ids.iter().any(|id| id == &bar_id) {
                self.doc.selected_ids = vec![bar_id.clone()];
                self.outgoing_events.push(CanvasEvent::SelectionChanged {
                    ids: self.doc.selected_ids.clone(),
                });
            }
            self.start_move_2d(x, y, bw, bh, bar_id);
            return;
        }

        // 2. Hit-test unlocked, non-mouse-through layers top-to-bottom.
        if let Some(hit_idx) =
            hit_test_editor_2d_layers(&self.doc.active_board.layers, board_pt, bw, bh)
        {
            let hit_layer = &self.doc.active_board.layers[hit_idx];
            let hit_id = hit_layer.id.clone();
            let hit_group = hit_layer.group_id.clone();
            let is_outline_map = is_outline_map_layer(hit_layer);
            if is_outline_map && !ctrl && !shift {
                let was_already_selected = self.doc.selected_ids.as_slice() == [hit_id.as_str()];
                #[cfg(feature = "map2d")]
                let hit_back_btn = self.map2d.hit_test_back_button(&hit_id, pos2(x, y));
                #[cfg(not(feature = "map2d"))]
                let hit_back_btn = false;
                self.editor_outline_map_click =
                    Some((hit_id.clone(), was_already_selected, hit_back_btn));
            }
            let is_whale = hit_layer.is_whaletwin();
            let whale_interactive =
                is_whale && hit_layer.twin_scene.is_some() && hit_layer.widget_config.should_load;
            let whale_sub_rect = if whale_interactive {
                let r = transform.board_rect_to_viewport(layer_rect_on_board(hit_layer, bw, bh));
                [r.x, r.y, r.w, r.h]
            } else {
                [0.0; 4]
            };

            if has_parent_hierarchy(&self.doc.active_board.layers, hit_layer) {
                const DOUBLE_CLICK_INTERVAL_MS: f64 = 500.0;
                let root_id = topmost_ancestor_id(&self.doc.active_board.layers, &hit_id);
                let now_ms = self.last_tick_ms;
                let is_double_same_subtree =
                    self.editor_last_click
                        .take()
                        .is_some_and(|(prev_root, prev_pos, prev_ms)| {
                            prev_root == root_id
                                && !pointer_dragged(prev_pos, x, y)
                                && (0.0..=DOUBLE_CLICK_INTERVAL_MS).contains(&(now_ms - prev_ms))
                        });
                if !is_double_same_subtree {
                    self.editor_last_click = Some((root_id.clone(), [x, y], now_ms));
                }

                if ctrl || is_double_same_subtree {
                    if self.doc.selected_ids.as_slice() != [hit_id.as_str()] {
                        self.doc.selected_ids = vec![hit_id.clone()];
                        self.outgoing_events.push(CanvasEvent::SelectionChanged {
                            ids: self.doc.selected_ids.clone(),
                        });
                    }
                } else if shift {
                    let target_id = if self.doc.selected_ids.iter().any(|id| id == &hit_id) {
                        hit_id.clone()
                    } else {
                        root_id
                    };
                    if let Some(pos) = self.doc.selected_ids.iter().position(|id| id == &target_id)
                    {
                        self.doc.selected_ids.remove(pos);
                    } else {
                        self.doc.selected_ids.push(target_id);
                    }
                    self.outgoing_events.push(CanvasEvent::SelectionChanged {
                        ids: self.doc.selected_ids.clone(),
                    });
                } else {
                    let inside_drilled_child = self.doc.selected_ids.iter().any(|sel_id| {
                        if sel_id == &root_id
                            || topmost_ancestor_id(&self.doc.active_board.layers, sel_id) != root_id
                        {
                            return false;
                        }
                        sel_id == &hit_id
                            || collect_descendant_ids(&self.doc.active_board.layers, sel_id)
                                .iter()
                                .any(|desc_id| desc_id == &hit_id)
                    });
                    if !inside_drilled_child
                        && self.doc.selected_ids.as_slice() != [root_id.as_str()]
                    {
                        self.doc.selected_ids = vec![root_id];
                        self.outgoing_events.push(CanvasEvent::SelectionChanged {
                            ids: self.doc.selected_ids.clone(),
                        });
                    }
                }
            } else {
                self.editor_last_click = None;
                if ctrl || shift {
                    if let Some(pos) = self.doc.selected_ids.iter().position(|id| id == &hit_id) {
                        self.doc.selected_ids.remove(pos);
                    } else {
                        self.doc.selected_ids.push(hit_id.clone());
                    }
                    self.outgoing_events.push(CanvasEvent::SelectionChanged {
                        ids: self.doc.selected_ids.clone(),
                    });
                } else if !self.doc.selected_ids.iter().any(|id| id == &hit_id) {
                    let mut next = vec![hit_id.clone()];
                    if let Some(gid) = hit_group
                        && is_legacy_flat_group(&self.doc.active_board.layers, &gid)
                    {
                        for l in &self.doc.active_board.layers {
                            if l.group_id.as_deref() == Some(gid.as_str())
                                && l.id != hit_id
                                && !l.locked
                                && !digitaltwin_scene::is_layer_effectively_hidden(
                                    l,
                                    &self.doc.active_board.layers,
                                )
                            {
                                next.push(l.id.clone());
                            }
                        }
                    }
                    self.doc.selected_ids = next;
                    self.outgoing_events.push(CanvasEvent::SelectionChanged {
                        ids: self.doc.selected_ids.clone(),
                    });
                }
            }

            // Shanhaibi parity: dragging inside a `whaletwin` body orbits its 3D camera,
            // while moving the 3D window on the 2D board requires dragging its top bar.
            if is_whale {
                if whale_interactive && !ctrl && !shift {
                    self.embedded.active_layer_id = Some(hit_id.clone());
                    self.gesture = Some(Gesture::EmbeddedOrbit3D {
                        layer_id: hit_id,
                        sub_rect: whale_sub_rect,
                        last_pointer: [x, y],
                        moved: false,
                    });
                }
                return;
            }

            self.start_move_2d(x, y, bw, bh, hit_id);
            return;
        }

        // 2b. Preserve tree-selected `mouse_through` layer when dragging directly over it with no opaque target beneath.
        if let Some(mt_idx) =
            hit_test_2d_layers(&self.doc.active_board.layers, board_pt, bw, bh, true)
        {
            let mt_layer = &self.doc.active_board.layers[mt_idx];
            if mt_layer.widget_config.mouse_through
                && self.doc.selected_ids.iter().any(|id| id == &mt_layer.id)
            {
                return;
            }
        }

        // 3. Clicked empty canvas / locked layer: clear selection (unless additive) and start marquee.
        self.editor_last_click = None;
        if !ctrl && !shift && !self.doc.selected_ids.is_empty() {
            self.doc.selected_ids.clear();
            self.outgoing_events
                .push(CanvasEvent::SelectionChanged { ids: Vec::new() });
        }
        self.gesture = Some(Gesture::Marquee2D {
            start: [x, y],
            current: [x, y],
        });
    }

    /// Handles pointer move in logical viewport pixels.
    pub fn pointer_move(&mut self, x: f32, y: f32, shift: bool, space: bool) {
        if self
            .chart_hit_synced_pos
            .is_some_and(|p| (p[0] - x).abs() >= 0.5 || (p[1] - y).abs() >= 0.5)
        {
            self.chart_hit_synced_pos = None;
        }
        let prev_pointer_pos = self.last_pointer_pos;
        self.pointer_pos = Some([x, y]);
        self.last_pointer_pos = Some([x, y]);
        self.dirty_draw = true;

        let is_runtime_3d_with_foreboard = self.doc.mode != RenderMode::Editor
            && self.doc.active_board.view == SceneView::Scene
            && self.doc.foreboard.is_some();

        if self.is_runtime_board() || is_runtime_3d_with_foreboard {
            let had_press = self.runtime_press.is_some();
            if self
                .runtime_press
                .as_ref()
                .is_some_and(|(_, start)| pointer_dragged(*start, x, y))
            {
                self.runtime_press = None;
            }
            if self.gesture.is_none() {
                let hit = self.runtime_layer_at(x, y);
                if self.runtime_hovered_layer.as_deref() != hit {
                    let hit = hit.map(str::to_owned);
                    if let Some(id) = self.runtime_hovered_layer.take() {
                        self.emit_layer_interaction(id, "layer-mouseleave");
                    }
                    if let Some(id) = &hit {
                        self.emit_layer_interaction(id.clone(), "layer-mouseenter");
                    }
                    self.runtime_hovered_layer = hit;
                }
            }
            if is_runtime_3d_with_foreboard
                && (had_press || self.runtime_hovered_layer.is_some())
                && self.gesture.is_none()
            {
                return;
            }
        }

        if self.is_runtime_board() {
            if self.gesture.is_none() {
                if let Some((layer_id, sub_rect)) = self.interactive_embedded_at(x, y) {
                    let next_hover = self.find_embedded_board(&layer_id).and_then(|board| {
                        let proj = self.embedded_projection_params(
                            &layer_id,
                            board,
                            [sub_rect[2], sub_rect[3]],
                        );
                        let (ro, rd) =
                            Self::viewport_ray_for_rect(sub_rect, board.camera, &proj, x, y)?;
                        Self::pick_embedded_object_with_bounds(
                            board,
                            &self.node_world_bounds,
                            ro,
                            rd,
                            true,
                        )
                        .or_else(|| {
                            board
                                .twin_scene_doc
                                .as_ref()
                                .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                        })
                        .map(|(id, _, _, monomer_id)| (id, monomer_id))
                    });
                    let next_node_id = next_hover.as_ref().map(|(id, _)| id.clone());
                    let next_monomer_id = next_hover.as_ref().and_then(|(_, m)| m.clone());
                    if self.embedded.hovered_node_id != next_node_id
                        || self.embedded.hovered_monomer_id != next_monomer_id
                    {
                        if let Some(old_id) = self.embedded.hovered_node_id.take() {
                            let old_mono = self.embedded.hovered_monomer_id.take();
                            let evt_layer = self
                                .embedded
                                .active_layer_id
                                .clone()
                                .unwrap_or_else(|| layer_id.clone());
                            self.outgoing_events.push(CanvasEvent::ObjectHoverLeave {
                                layer_id: evt_layer,
                                node_id: old_id,
                                monomer_id: old_mono,
                            });
                        }
                        if let Some(new_id) = &next_node_id {
                            self.embedded.active_layer_id = Some(layer_id.clone());
                            self.outgoing_events.push(CanvasEvent::ObjectHoverEnter {
                                layer_id,
                                node_id: new_id.clone(),
                                monomer_id: next_monomer_id.clone(),
                            });
                        }
                        self.embedded.hovered_node_id = next_node_id;
                        self.embedded.hovered_monomer_id = next_monomer_id;
                        self.dirty_draw = true;
                    }
                } else if self.embedded.hovered_node_id.is_some()
                    || self.embedded.hovered_monomer_id.is_some()
                {
                    if let Some(old_id) = self.embedded.hovered_node_id.take()
                        && let Some(layer_id) = self.embedded.active_layer_id.clone()
                    {
                        let old_mono = self.embedded.hovered_monomer_id.take();
                        self.outgoing_events.push(CanvasEvent::ObjectHoverLeave {
                            layer_id,
                            node_id: old_id,
                            monomer_id: old_mono,
                        });
                    }
                    self.embedded.hovered_monomer_id = None;
                    self.dirty_draw = true;
                }
            }
        } else if self.doc.mode != RenderMode::Editor
            && self.doc.active_board.view == SceneView::Scene
            && self.gesture.is_none()
        {
            let next_hover = self
                .viewport_ray(x, y)
                .and_then(|(ro, rd)| {
                    self.pick_3d_v2_node_filtered(ro, rd, true).or_else(|| {
                        self.active_twin_settings()
                            .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                    })
                })
                .map(|(id, _, _, mono)| (id, mono));
            let next_node_id = next_hover.as_ref().map(|(id, _)| id.clone());
            let next_monomer_id = next_hover.as_ref().and_then(|(_, m)| m.clone());
            if self.scene_hovered_node_id != next_node_id
                || self.scene_hovered_monomer_id != next_monomer_id
            {
                if let Some(old_id) = self.scene_hovered_node_id.take() {
                    let old_mono = self.scene_hovered_monomer_id.take();
                    self.outgoing_events.push(CanvasEvent::ObjectHoverLeave {
                        layer_id: String::new(),
                        node_id: old_id,
                        monomer_id: old_mono,
                    });
                }
                if let Some(new_id) = &next_node_id {
                    self.outgoing_events.push(CanvasEvent::ObjectHoverEnter {
                        layer_id: String::new(),
                        node_id: new_id.clone(),
                        monomer_id: next_monomer_id.clone(),
                    });
                }
                self.scene_hovered_node_id = next_node_id;
                self.scene_hovered_monomer_id = next_monomer_id;
                self.dirty_draw = true;
            }
        }
        let Some(gesture) = self.gesture.take() else {
            if self.input_keys.pointer_locked
                && let Some([lx, ly]) = prev_pointer_pos
            {
                let dx = x - lx;
                let dy = y - ly;
                if dx.is_finite()
                    && dy.is_finite()
                    && (dx.abs() > 1e-4 || dy.abs() > 1e-4)
                    && dx.hypot(dy) < 500.0
                {
                    self.pointer_move_delta(dx, dy);
                }
            }
            if self.doc.mode == RenderMode::Editor {
                if self.doc.active_board.view == SceneView::Board {
                    let transform = self.recompute_transform(false);
                    let pt = transform.viewport_to_board_point(x, y);
                    let bw = self.doc.active_board.settings.width_px;
                    let bh = self.doc.active_board.settings.height_px;
                    if let Some(edit_id) = self.map2d_editing_layer_id.clone() {
                        self.overlay.hovered_drag_bar_id = None;
                        self.overlay.hovered_id = None;
                        if self.editing_map2d_contains(&edit_id, x, y, transform) {
                            self.dirty_draw = true;
                        }
                    } else if let Some(bar_id) = self.hit_test_whaletwin_drag_bar(x, y, &transform)
                    {
                        self.overlay.hovered_drag_bar_id = Some(bar_id.clone());
                        self.overlay.hovered_id = Some(bar_id);
                    } else {
                        self.overlay.hovered_drag_bar_id = None;
                        let hovered_idx =
                            hit_test_editor_2d_layers(&self.doc.active_board.layers, pt, bw, bh);
                        self.overlay.hovered_id =
                            hovered_idx.map(|idx| self.doc.active_board.layers[idx].id.clone());
                        if let Some(idx) = hovered_idx
                            && is_outline_map_layer(&self.doc.active_board.layers[idx])
                        {
                            self.dirty_draw = true;
                        }
                    }
                } else {
                    let hud_hit = self.hud_3d_layout().hit_test(pos2(x, y));
                    self.hovered_hud = hud_hit;
                    if hud_hit.is_some() {
                        self.hovered_gizmo = None;
                        if self.overlay.hovered_id.take().is_some() {
                            self.dirty_draw = true;
                        }
                    } else {
                        let proj = self.active_projection_params(self.viewport_size);
                        self.hovered_gizmo = self.active_gizmo_frame().and_then(|(_, frame)| {
                            hit_test_gizmo(
                                [x, y],
                                frame,
                                self.gizmo_mode,
                                self.doc.active_board.camera,
                                &proj,
                                self.viewport_size,
                            )
                        });
                        // Shanhaibi 1:1 editor parity: regular 3D models do not yellow-highlight on
                        // idle hover in Editor mode; keep hover tracking only for 3D Map regions
                        // (which display hover region labels/feedback).
                        let next_hover_id = if self.hovered_gizmo.is_some() {
                            None
                        } else {
                            self.viewport_ray(x, y)
                                .and_then(|(ro, rd)| self.pick_3d_editor_map3d_node(ro, rd))
                                .map(|(id, _)| id)
                        };
                        if self.overlay.hovered_id != next_hover_id {
                            self.overlay.hovered_id = next_hover_id;
                            self.dirty_draw = true;
                        }
                    }
                }
            }
            return;
        };

        match gesture {
            Gesture::MediaPan {
                layer_id,
                start_pointer,
                start_pan,
            } => {
                let view = self.media_views.entry(layer_id).or_default();
                view.pan_x = start_pan[0] + (x - start_pointer[0]);
                view.pan_y = start_pan[1] + (y - start_pointer[1]);
                self.dirty_draw = true;
            }
            Gesture::Map2dPan {
                layer_id,
                start_pointer,
                last_pointer,
                mut dragged,
            } => {
                let total_dist = (x - start_pointer[0]).hypot(y - start_pointer[1]);
                if total_dist > 4.0 {
                    dragged = true;
                }
                if dragged {
                    let dx = x - last_pointer[0];
                    let dy = y - last_pointer[1];
                    if dx.abs() > 0.1 || dy.abs() > 0.1 {
                        #[cfg(feature = "map2d")]
                        self.map2d.pan_layer(&layer_id, dx, dy);
                        #[cfg(not(feature = "map2d"))]
                        let _ = (&layer_id, dx, dy);
                        self.dirty_draw = true;
                    }
                }
                self.gesture = Some(Gesture::Map2dPan {
                    layer_id,
                    start_pointer,
                    last_pointer: [x, y],
                    dragged,
                });
            }
            Gesture::PanCanvas {
                start_pointer,
                start_pan,
            } => {
                if self.doc.mode == RenderMode::Editor && !space {
                    return;
                }
                let dx = x - start_pointer[0];
                let dy = y - start_pointer[1];
                self.doc.pan_offset = [start_pan[0] + dx, start_pan[1] + dy];
                self.recompute_transform(true);
                self.gesture = Some(Gesture::PanCanvas {
                    start_pointer,
                    start_pan,
                });
            }
            Gesture::EmbeddedOrbit3D {
                layer_id,
                sub_rect,
                last_pointer,
                mut moved,
            } => {
                let dx = x - last_pointer[0];
                let dy = y - last_pointer[1];
                if moved || dx.hypot(dy) >= 3.0 {
                    moved = true;
                    if let Some(cam) = self.orbit_embedded_camera(&layer_id, dx * 0.008, dy * 0.008)
                    {
                        self.dirty_draw = true;
                        self.outgoing_events.push(CanvasEvent::CameraChanged {
                            position: cam.position,
                            target: cam.target,
                            commit: false,
                        });
                    }
                }
                self.gesture = Some(Gesture::EmbeddedOrbit3D {
                    layer_id,
                    sub_rect,
                    last_pointer: [x, y],
                    moved,
                });
            }
            Gesture::EmbeddedPan3D {
                layer_id,
                sub_rect,
                last_pointer,
                mut moved,
                button,
            } => {
                let dx = x - last_pointer[0];
                let dy = y - last_pointer[1];
                if moved || dx.hypot(dy) >= 2.0 {
                    moved = true;
                    if let Some(cam) = self.pan_embedded_camera(&layer_id, dx, dy) {
                        self.dirty_draw = true;
                        self.outgoing_events.push(CanvasEvent::CameraChanged {
                            position: cam.position,
                            target: cam.target,
                            commit: false,
                        });
                    }
                }
                self.gesture = Some(Gesture::EmbeddedPan3D {
                    layer_id,
                    sub_rect,
                    last_pointer: [x, y],
                    moved,
                    button,
                });
            }
            Gesture::Move2D {
                start_pointer,
                mut moved,
                mut locked_axis,
                primary_id,
                items,
            } => {
                let dx_vp = x - start_pointer[0];
                let dy_vp = y - start_pointer[1];
                if moved || dx_vp.hypot(dy_vp) >= 3.0 {
                    moved = true;
                    let transform = self.last_transform;
                    let bw = self.doc.active_board.settings.width_px;
                    let bh = self.doc.active_board.settings.height_px;
                    let mut dx_board = dx_vp / transform.scale_x.max(1e-5);
                    let mut dy_board = dy_vp / transform.scale_y.max(1e-5);
                    if shift {
                        let axis = *locked_axis.get_or_insert_with(|| {
                            if dx_vp.abs() >= dy_vp.abs() {
                                digitaltwin_scene::SnapAxis::X
                            } else {
                                digitaltwin_scene::SnapAxis::Y
                            }
                        });
                        match axis {
                            digitaltwin_scene::SnapAxis::X => dy_board = 0.0,
                            digitaltwin_scene::SnapAxis::Y => dx_board = 0.0,
                        }
                    } else {
                        locked_axis = None;
                    }
                    let threshold = 6.0 / transform.scale_x.max(1e-5);

                    let primary_item = items
                        .iter()
                        .find(|(id, ..)| id == &primary_id)
                        .unwrap_or(&items[0]);
                    let raw_primary = Rect2D::new(
                        primary_item.1.x + dx_board,
                        primary_item.1.y + dy_board,
                        primary_item.1.w,
                        primary_item.1.h,
                    );
                    let exclude: Vec<String> = items.iter().map(|(id, ..)| id.clone()).collect();
                    let (custom_v, custom_h) = if self.guides_visible {
                        (
                            self.custom_guides_v.as_slice(),
                            self.custom_guides_h.as_slice(),
                        )
                    } else {
                        (&[][..], &[][..])
                    };
                    let snap_out = solve_snap_move_ex(
                        raw_primary,
                        &self.doc.active_board.layers,
                        &exclude,
                        bw,
                        bh,
                        if self.guides_visible { threshold } else { 0.0 },
                        custom_v,
                        custom_h,
                    );
                    let mut snapped_primary = snap_out.rect;
                    if locked_axis == Some(digitaltwin_scene::SnapAxis::X) {
                        snapped_primary.y = primary_item.1.y;
                    } else if locked_axis == Some(digitaltwin_scene::SnapAxis::Y) {
                        snapped_primary.x = primary_item.1.x;
                    }
                    let applied_dx = snapped_primary.x - primary_item.1.x;
                    let applied_dy = snapped_primary.y - primary_item.1.y;

                    if self.guides_visible {
                        self.overlay.snap_guides = snap_out.guides;
                        self.overlay.snap_distance_lines = snap_out.distance_lines;
                    } else {
                        self.overlay.snap_guides.clear();
                        self.overlay.snap_distance_lines.clear();
                    }
                    self.overlay.hud_text = Some(format!(
                        "X:{:.0},Y:{:.0}",
                        snapped_primary.x.round(),
                        snapped_primary.y.round()
                    ));
                    self.overlay.hud_rect = Some(snapped_primary);

                    for (id, start_rect, orig_y, orig_size_y) in &items {
                        let next_rect = Rect2D::new(
                            start_rect.x + applied_dx,
                            start_rect.y + applied_dy,
                            start_rect.w,
                            start_rect.h,
                        );
                        let (center, size) =
                            board_rect_to_world(next_rect, *orig_y, *orig_size_y, bw, bh);
                        if let Some(layer) = self
                            .doc
                            .active_board
                            .layers
                            .iter_mut()
                            .find(|l| &l.id == id)
                        {
                            layer.center = center;
                            layer.size = size;
                        }
                        if id == &primary_id {
                            self.outgoing_events
                                .push(CanvasEvent::LayerTransformPreview {
                                    id: id.clone(),
                                    center,
                                    size,
                                    rotation_deg: None,
                                    rotation_euler: None,
                                });
                        }
                    }
                }
                self.gesture = Some(Gesture::Move2D {
                    start_pointer,
                    moved,
                    locked_axis,
                    primary_id,
                    items,
                });
            }
            Gesture::Resize2D {
                id,
                handle,
                start_pointer,
                start_rect,
                orig_y,
                orig_size_y,
                mut moved,
            } => {
                let dx_vp = x - start_pointer[0];
                let dy_vp = y - start_pointer[1];
                if moved || dx_vp.hypot(dy_vp) >= 2.0 {
                    moved = true;
                    let transform = self.last_transform;
                    let bw = self.doc.active_board.settings.width_px;
                    let bh = self.doc.active_board.settings.height_px;
                    let dx_board = dx_vp / transform.scale_x.max(1e-5);
                    let dy_board = dy_vp / transform.scale_y.max(1e-5);
                    let threshold = 6.0 / transform.scale_x.max(1e-5);

                    let (custom_v, custom_h) = if self.guides_visible {
                        (
                            self.custom_guides_v.as_slice(),
                            self.custom_guides_h.as_slice(),
                        )
                    } else {
                        (&[][..], &[][..])
                    };
                    let snap_out = solve_snap_resize_ex(
                        digitaltwin_scene::SnapResizeInput {
                            start: start_rect,
                            handle,
                            delta_board_px: [dx_board, dy_board],
                            keep_aspect: shift,
                            layers: &self.doc.active_board.layers,
                            exclude_id: &id,
                            board_size: [bw, bh],
                            threshold_px: if self.guides_visible { threshold } else { 0.0 },
                        },
                        custom_v,
                        custom_h,
                    );
                    let next_rect = snap_out.rect;
                    if self.guides_visible {
                        self.overlay.snap_guides = snap_out.guides;
                        self.overlay.snap_distance_lines = snap_out.distance_lines;
                    } else {
                        self.overlay.snap_guides.clear();
                        self.overlay.snap_distance_lines.clear();
                    }
                    self.overlay.hud_text = Some(format!(
                        "W:{:.0},H:{:.0}",
                        next_rect.w.round(),
                        next_rect.h.round()
                    ));
                    self.overlay.hud_rect = Some(next_rect);
                    let (center, size) =
                        board_rect_to_world(next_rect, orig_y, orig_size_y, bw, bh);
                    if let Some(layer) =
                        self.doc.active_board.layers.iter_mut().find(|l| l.id == id)
                    {
                        layer.center = center;
                        layer.size = size;
                    }
                    self.outgoing_events
                        .push(CanvasEvent::LayerTransformPreview {
                            id: id.clone(),
                            center,
                            size,
                            rotation_deg: None,
                            rotation_euler: None,
                        });
                }
                self.gesture = Some(Gesture::Resize2D {
                    id,
                    handle,
                    start_pointer,
                    start_rect,
                    orig_y,
                    orig_size_y,
                    moved,
                });
            }
            Gesture::Marquee2D { start, .. } => {
                let min_x = start[0].min(x);
                let min_y = start[1].min(y);
                let max_x = start[0].max(x);
                let max_y = start[1].max(y);
                if (max_x - min_x) > 4.0 || (max_y - min_y) > 4.0 {
                    self.overlay.marquee_rect = Some(egui::Rect::from_min_max(
                        pos2(min_x, min_y),
                        pos2(max_x, max_y),
                    ));
                }
                self.gesture = Some(Gesture::Marquee2D {
                    start,
                    current: [x, y],
                });
            }
            Gesture::Orbit3D {
                start_pointer,
                last_pointer,
                mut moved,
                click_action,
                start_pos,
                start_target,
            } => {
                if moved || (x - start_pointer[0]).hypot(y - start_pointer[1]) > 4.0 {
                    moved = true;
                    let dx = x - last_pointer[0];
                    let dy = y - last_pointer[1];
                    self.orbit_camera(dx * 0.008, dy * 0.008);
                    self.outgoing_events.push(CanvasEvent::CameraChanged {
                        position: self.doc.active_board.camera.position,
                        target: self.doc.active_board.camera.target,
                        commit: false,
                    });
                }
                self.gesture = Some(Gesture::Orbit3D {
                    start_pointer,
                    last_pointer: [x, y],
                    moved,
                    click_action,
                    start_pos,
                    start_target,
                });
            }
            Gesture::Pan3D {
                last_pointer,
                mut moved,
                button,
            } => {
                let dx = x - last_pointer[0];
                let dy = y - last_pointer[1];
                if moved || dx.hypot(dy) >= 2.0 {
                    moved = true;
                    self.pan_camera(dx, dy);
                    self.outgoing_events.push(CanvasEvent::CameraChanged {
                        position: self.doc.active_board.camera.position,
                        target: self.doc.active_board.camera.target,
                        commit: false,
                    });
                }
                self.gesture = Some(Gesture::Pan3D {
                    last_pointer: [x, y],
                    moved,
                    button,
                });
            }
            Gesture::Gizmo3D {
                id,
                mode,
                handle,
                frame,
                start_pointer,
                start_center,
                start_bounds,
                start_node_world_pos,
                start_size,
                start_rot_xyz,
                start_node_scale,
                has_paired_node,
                parent_mirrored,
                start_axis_t,
                start_plane_hit,
                start_angle_rad,
                ring_tangent_2d,
                use_screen_tangent,
                mut moved,
            } => {
                let dist = (x - start_pointer[0]).hypot(y - start_pointer[1]);
                if moved || dist >= 2.0 {
                    moved = true;
                    let use_snap = self.gizmo_snap || shift;
                    let start_c = Vec3::from_array(start_center);

                    if handle.rotate_axis().is_some() {
                        self.active_gizmo_snap_guides.clear();
                        let axis_idx = handle.rotate_axis().unwrap_or(1);
                        let (u, v, normal) = frame.ring_basis(axis_idx);
                        let mut delta_rad_opt = None;
                        if !use_screen_tangent
                            && let Some((ro_arr, rd_arr)) = self.viewport_ray(x, y)
                        {
                            let ro = Vec3::from_array(ro_arr);
                            let rd = Vec3::from_array(rd_arr).normalize_or_zero();
                            if rd.dot(normal).abs() >= 0.08
                                && let Some(hit_now) = ray_plane_intersect(ro, rd, start_c, normal)
                            {
                                let rel = hit_now - start_c;
                                let ru = rel.dot(u);
                                let rv = rel.dot(v);
                                if ru * ru + rv * rv > 1e-4 {
                                    let angle_now = rv.atan2(ru);
                                    let mut d = angle_now - start_angle_rad;
                                    if d > std::f32::consts::PI {
                                        d -= std::f32::consts::TAU;
                                    } else if d < -std::f32::consts::PI {
                                        d += std::f32::consts::TAU;
                                    }
                                    delta_rad_opt = Some(d);
                                }
                            }
                        }
                        if delta_rad_opt.is_none() {
                            let proj_px = (x - start_pointer[0]) * ring_tangent_2d[0]
                                + (y - start_pointer[1]) * ring_tangent_2d[1];
                            delta_rad_opt = Some((proj_px * 0.75).to_radians());
                        }

                        if let Some(delta_rad) = delta_rad_opt {
                            let raw_delta_deg =
                                snap_step(delta_rad.to_degrees(), ROTATE_SNAP_STEP_DEG, use_snap);
                            let signed_delta_deg =
                                if axis_idx == 1 && (has_paired_node ^ parent_mirrored) {
                                    -raw_delta_deg
                                } else {
                                    raw_delta_deg
                                };
                            let mut next_rot_xyz = start_rot_xyz;
                            next_rot_xyz[axis_idx] =
                                normalize_angle_deg(start_rot_xyz[axis_idx] + signed_delta_deg);
                            self.active_rotate_sweep = Some((
                                axis_idx,
                                start_angle_rad,
                                start_angle_rad + raw_delta_deg.to_radians(),
                            ));
                            let mut preview_center_size = None;
                            if let Some(layer) =
                                self.doc.active_board.layers.iter_mut().find(|l| l.id == id)
                            {
                                layer.style.rotate_x_deg = next_rot_xyz[0];
                                layer.style.rotation_deg = next_rot_xyz[1];
                                layer.style.rotate_y_deg = next_rot_xyz[2];
                                preview_center_size = Some((layer.center, layer.size));
                            }
                            if let Some(cs) = self.sync_paired_twin_node_rotation(&id, next_rot_xyz)
                                && preview_center_size.is_none()
                            {
                                preview_center_size = Some(cs);
                            }
                            if preview_center_size.is_none()
                                && let Some(cs) = self.sync_twin_camera_rotation(&id, next_rot_xyz)
                            {
                                preview_center_size = Some(cs);
                            }
                            if let Some((center, size)) = preview_center_size {
                                let axis_name = match axis_idx {
                                    0 => "X",
                                    1 => "Y",
                                    _ => "Z",
                                };
                                let snap_tag = if use_snap { " [15°吸附]" } else { "" };
                                self.scene_revision = self.scene_revision.wrapping_add(1);
                                self.overlay.hud_text = Some(format!(
                                    "旋转 {}: Δ{:+.1}° → {:.1}°  (X {:.1}° · Y {:.1}° · Z {:.1}°){}",
                                    axis_name,
                                    signed_delta_deg,
                                    next_rot_xyz[axis_idx],
                                    next_rot_xyz[0],
                                    next_rot_xyz[1],
                                    next_rot_xyz[2],
                                    snap_tag
                                ));
                                self.outgoing_events
                                    .push(CanvasEvent::LayerTransformPreview {
                                        id: id.clone(),
                                        center,
                                        size,
                                        rotation_deg: Some(next_rot_xyz[1]),
                                        rotation_euler: Some(next_rot_xyz),
                                    });
                            }
                        }
                    } else {
                        match mode {
                            GizmoMode::Translate => {
                                let mut guides_out: Vec<Gizmo3DSnapGuide> = Vec::new();
                                let next_c = if let Some((ro_arr, rd_arr)) = self.viewport_ray(x, y)
                                {
                                    let ro = Vec3::from_array(ro_arr);
                                    let rd = Vec3::from_array(rd_arr);
                                    match handle {
                                        GizmoHandle::AxisX
                                        | GizmoHandle::AxisY
                                        | GizmoHandle::AxisZ => {
                                            let axis_idx = match handle {
                                                GizmoHandle::AxisX => 0,
                                                GizmoHandle::AxisY => 1,
                                                _ => 2,
                                            };
                                            let axis_dir = frame.axes[axis_idx];
                                            if let Some(t_now) =
                                                closest_axis_param(ro, rd, start_c, axis_dir)
                                            {
                                                let raw_delta = t_now - start_axis_t;
                                                if use_snap {
                                                    let abs_dir = axis_dir.abs();
                                                    let max_comp = abs_dir.max_element();
                                                    if max_comp > 0.98 {
                                                        let world_ax = if abs_dir.x >= abs_dir.y
                                                            && abs_dir.x >= abs_dir.z
                                                        {
                                                            0
                                                        } else if abs_dir.y >= abs_dir.z {
                                                            1
                                                        } else {
                                                            2
                                                        };
                                                        let mut enabled = [false; 3];
                                                        enabled[world_ax] = true;
                                                        let (snapped_c, snap_guides) = self
                                                            .compute_3d_translate_snap(
                                                                &id,
                                                                start_c,
                                                                start_bounds,
                                                                axis_dir * raw_delta,
                                                                enabled,
                                                            );
                                                        guides_out = snap_guides;
                                                        snapped_c
                                                    } else {
                                                        let snapped_t = snap_step(
                                                            raw_delta,
                                                            self.translate_grid_step(),
                                                            true,
                                                        );
                                                        start_c + axis_dir * snapped_t
                                                    }
                                                } else {
                                                    start_c + axis_dir * raw_delta
                                                }
                                            } else {
                                                start_c
                                            }
                                        }
                                        GizmoHandle::PlaneXY
                                        | GizmoHandle::PlaneXZ
                                        | GizmoHandle::PlaneYZ => {
                                            let (u, v, normal) = match handle {
                                                GizmoHandle::PlaneXY => {
                                                    (frame.axes[0], frame.axes[1], frame.axes[2])
                                                }
                                                GizmoHandle::PlaneXZ => {
                                                    (frame.axes[0], frame.axes[2], frame.axes[1])
                                                }
                                                _ => (frame.axes[1], frame.axes[2], frame.axes[0]),
                                            };
                                            if let Some(hit_now) =
                                                ray_plane_intersect(ro, rd, start_c, normal)
                                            {
                                                let raw_delta_hit = hit_now - start_plane_hit;
                                                let raw_du = raw_delta_hit.dot(u);
                                                let raw_dv = raw_delta_hit.dot(v);
                                                if use_snap {
                                                    let u_abs = u.abs();
                                                    let v_abs = v.abs();
                                                    if u_abs.max_element() > 0.98
                                                        && v_abs.max_element() > 0.98
                                                    {
                                                        let mut enabled = [false; 3];
                                                        for dir_abs in [u_abs, v_abs] {
                                                            let ax = if dir_abs.x >= dir_abs.y
                                                                && dir_abs.x >= dir_abs.z
                                                            {
                                                                0
                                                            } else if dir_abs.y >= dir_abs.z {
                                                                1
                                                            } else {
                                                                2
                                                            };
                                                            enabled[ax] = true;
                                                        }
                                                        let (snapped_c, snap_guides) = self
                                                            .compute_3d_translate_snap(
                                                                &id,
                                                                start_c,
                                                                start_bounds,
                                                                u * raw_du + v * raw_dv,
                                                                enabled,
                                                            );
                                                        guides_out = snap_guides;
                                                        snapped_c
                                                    } else {
                                                        let du = snap_step(
                                                            raw_du,
                                                            self.translate_grid_step(),
                                                            true,
                                                        );
                                                        let dv = snap_step(
                                                            raw_dv,
                                                            self.translate_grid_step(),
                                                            true,
                                                        );
                                                        start_c + u * du + v * dv
                                                    }
                                                } else {
                                                    start_c + u * raw_du + v * raw_dv
                                                }
                                            } else {
                                                start_c
                                            }
                                        }
                                        _ => start_c,
                                    }
                                } else {
                                    start_c
                                };

                                self.active_gizmo_snap_guides = guides_out;
                                let world_delta = next_c - start_c;
                                let next_node_world =
                                    Vec3::from_array(start_node_world_pos) + world_delta;
                                let clamped = [
                                    next_node_world.x.clamp(-10_000.0, 10_000.0),
                                    next_node_world.y.clamp(-10_000.0, 10_000.0),
                                    next_node_world.z.clamp(-10_000.0, 10_000.0),
                                ];
                                let mut preview_center_size = None;
                                if let Some(layer) =
                                    self.doc.active_board.layers.iter_mut().find(|l| l.id == id)
                                {
                                    layer.center = clamped;
                                    preview_center_size = Some((clamped, layer.size));
                                }
                                if let Some((local_pos, node_size)) =
                                    self.sync_paired_twin_node_position(&id, clamped)
                                    && preview_center_size.is_none()
                                {
                                    preview_center_size = Some((local_pos, node_size));
                                }
                                if preview_center_size.is_none()
                                    && let Some(cs) = self.sync_twin_camera_position(&id, clamped)
                                {
                                    preview_center_size = Some(cs);
                                }
                                if let Some((preview_center, sz)) = preview_center_size {
                                    let delta_summary = match handle {
                                        GizmoHandle::AxisX => format!("ΔX {:+.2}m", world_delta.x),
                                        GizmoHandle::AxisY => format!("ΔY {:+.2}m", world_delta.y),
                                        GizmoHandle::AxisZ => format!("ΔZ {:+.2}m", world_delta.z),
                                        GizmoHandle::PlaneXY => {
                                            format!(
                                                "ΔX {:+.2}  ΔY {:+.2}m",
                                                world_delta.x, world_delta.y
                                            )
                                        }
                                        GizmoHandle::PlaneXZ => {
                                            format!(
                                                "ΔX {:+.2}  ΔZ {:+.2}m",
                                                world_delta.x, world_delta.z
                                            )
                                        }
                                        GizmoHandle::PlaneYZ => {
                                            format!(
                                                "ΔY {:+.2}  ΔZ {:+.2}m",
                                                world_delta.y, world_delta.z
                                            )
                                        }
                                        _ => format!(
                                            "Δ({:+.2}, {:+.2}, {:+.2})m",
                                            world_delta.x, world_delta.y, world_delta.z
                                        ),
                                    };
                                    let final_bottom_y = start_bounds.0[1] + world_delta.y;
                                    let elev_hint = if matches!(
                                        handle,
                                        GizmoHandle::AxisY
                                            | GizmoHandle::PlaneXY
                                            | GizmoHandle::PlaneYZ
                                    ) {
                                        if final_bottom_y.abs() <= 0.02 {
                                            " · 贴地".to_owned()
                                        } else {
                                            format!(" · 离地 {:.2}m", final_bottom_y)
                                        }
                                    } else {
                                        String::new()
                                    };
                                    let snap_badge = if let Some(first) =
                                        self.active_gizmo_snap_guides.first()
                                    {
                                        format!(" [{}]", first.label)
                                    } else if use_snap {
                                        " [网格吸附]".to_owned()
                                    } else {
                                        String::new()
                                    };
                                    self.scene_revision = self.scene_revision.wrapping_add(1);
                                    self.overlay.hud_text = Some(format!(
                                        "{}  {} · ({:.2}, {:.2}, {:.2}){}{}",
                                        handle.label(),
                                        delta_summary,
                                        preview_center[0],
                                        preview_center[1],
                                        preview_center[2],
                                        elev_hint,
                                        snap_badge
                                    ));
                                    self.outgoing_events
                                        .push(CanvasEvent::LayerTransformPreview {
                                            id: id.clone(),
                                            center: preview_center,
                                            size: sz,
                                            rotation_deg: None,
                                            rotation_euler: None,
                                        });
                                }
                            }
                            GizmoMode::Scale => {
                                self.active_gizmo_snap_guides.clear();
                                let mut scale_ratio = 1.0_f32;
                                let next_size = match handle {
                                    GizmoHandle::ScaleUniform => {
                                        let drag = (x - start_pointer[0]) - (y - start_pointer[1]);
                                        let factor = (1.0 + drag * 0.006).clamp(0.05, 50.0);
                                        let sz = [
                                            snap_step(
                                                (start_size[0] * factor).max(0.1),
                                                SCALE_SNAP_STEP,
                                                use_snap,
                                            )
                                            .clamp(0.1, 10_000.0),
                                            snap_step(
                                                (start_size[1] * factor).max(0.1),
                                                SCALE_SNAP_STEP,
                                                use_snap,
                                            )
                                            .clamp(0.1, 10_000.0),
                                            snap_step(
                                                (start_size[2] * factor).max(0.1),
                                                SCALE_SNAP_STEP,
                                                use_snap,
                                            )
                                            .clamp(0.1, 10_000.0),
                                        ];
                                        scale_ratio = sz[0] / start_size[0].max(1e-4);
                                        sz
                                    }
                                    GizmoHandle::AxisX
                                    | GizmoHandle::AxisY
                                    | GizmoHandle::AxisZ => {
                                        let axis_idx = match handle {
                                            GizmoHandle::AxisX => 0,
                                            GizmoHandle::AxisY => 1,
                                            _ => 2,
                                        };
                                        let mut sz = start_size;
                                        if let Some((ro_arr, rd_arr)) = self.viewport_ray(x, y)
                                            && let Some(t_now) = closest_axis_param(
                                                Vec3::from_array(ro_arr),
                                                Vec3::from_array(rd_arr),
                                                start_c,
                                                frame.axes[axis_idx],
                                            )
                                        {
                                            let sign = if start_axis_t < 0.0 { -1.0 } else { 1.0 };
                                            let delta = (t_now - start_axis_t) * sign;
                                            sz[axis_idx] = snap_step(
                                                (start_size[axis_idx] + delta * 2.0).max(0.1),
                                                SCALE_SNAP_STEP,
                                                use_snap,
                                            )
                                            .clamp(0.1, 10_000.0);
                                        }
                                        scale_ratio = sz[axis_idx] / start_size[axis_idx].max(1e-4);
                                        sz
                                    }
                                    _ => start_size,
                                };

                                let mut preview_center = None;
                                if let Some(layer) =
                                    self.doc.active_board.layers.iter_mut().find(|l| l.id == id)
                                {
                                    layer.size = next_size;
                                    preview_center = Some(layer.center);
                                }
                                if let Some(nc) = self.sync_paired_twin_node_size(
                                    &id,
                                    start_size,
                                    next_size,
                                    start_node_scale,
                                ) && preview_center.is_none()
                                {
                                    preview_center = Some(nc);
                                }
                                if let Some(center) = preview_center {
                                    let snap_tag = if use_snap { " [吸附]" } else { "" };
                                    self.scene_revision = self.scene_revision.wrapping_add(1);
                                    self.overlay.hud_text = Some(format!(
                                        "缩放 ×{:.2}  宽 {:.2} × 高 {:.2} × 深 {:.2} m{}",
                                        scale_ratio,
                                        next_size[0],
                                        next_size[1],
                                        next_size[2],
                                        snap_tag
                                    ));
                                    self.outgoing_events
                                        .push(CanvasEvent::LayerTransformPreview {
                                            id: id.clone(),
                                            center,
                                            size: next_size,
                                            rotation_deg: None,
                                            rotation_euler: None,
                                        });
                                }
                            }
                            GizmoMode::Rotate | GizmoMode::Orbit => {
                                self.active_gizmo_snap_guides.clear();
                            }
                        }
                    }
                }
                self.gesture = Some(Gesture::Gizmo3D {
                    id,
                    mode,
                    handle,
                    frame,
                    start_pointer,
                    start_center,
                    start_bounds,
                    start_node_world_pos,
                    start_size,
                    start_rot_xyz,
                    start_node_scale,
                    has_paired_node,
                    parent_mirrored,
                    start_axis_t,
                    start_plane_hit,
                    start_angle_rad,
                    ring_tangent_2d,
                    use_screen_tangent,
                    moved,
                });
            }
        }
    }

    /// Handles pointer release or cancellation.
    pub fn pointer_up(&mut self, x: f32, y: f32, commit: bool) {
        self.dirty_draw = true;
        self.primary_pointer_down = false;
        if let Some((scope_key, node_id, item_key, start_xy)) = self.armed_popup_close.take() {
            if commit && !pointer_dragged(start_xy, x, y) {
                self.dismiss_popup(&scope_key, &node_id, item_key.as_deref());
            }
            self.pointer_pos = Some([x, y]);
            return;
        }
        if commit {
            if let Some(chart_gesture) = self.chart_gesture.as_mut() {
                self.pointer_pos = Some([x, y]);
                chart_gesture.released = true;
            }
        } else {
            self.chart_gesture = None;
        }
        self.overlay.snap_guides.clear();
        self.overlay.snap_distance_lines.clear();
        self.overlay.hud_text = None;
        self.overlay.hud_rect = None;
        self.overlay.active_handle = None;
        self.overlay.marquee_rect = None;
        self.active_gizmo = None;
        self.active_rotate_sweep = None;
        self.active_axis_dir = None;
        self.active_gizmo_snap_guides.clear();

        if self.doc.mode != RenderMode::Editor {
            let click = self.runtime_press.take().and_then(|(id, start)| {
                (commit
                    && !pointer_dragged(start, x, y)
                    && self.runtime_layer_at(x, y) == Some(id.as_str()))
                .then_some(id)
            });
            if let Some(id) = click {
                self.complete_runtime_click(id, x, y);
            } else {
                self.runtime_last_click = None;
            }
        }
        let Some(gesture) = self.gesture.take() else {
            return;
        };
        if !commit {
            if let Gesture::Gizmo3D {
                id,
                start_center,
                start_size,
                start_rot_xyz,
                start_node_scale,
                moved: true,
                ..
            } = gesture
            {
                if let Some(layer) = self.doc.active_board.layers.iter_mut().find(|l| l.id == id) {
                    layer.center = start_center;
                    layer.size = start_size;
                    layer.style.rotate_x_deg = start_rot_xyz[0];
                    layer.style.rotation_deg = start_rot_xyz[1];
                    layer.style.rotate_y_deg = start_rot_xyz[2];
                }
                self.sync_paired_twin_node_pose(&id, start_center, start_rot_xyz);
                let _ =
                    self.sync_paired_twin_node_size(&id, start_size, start_size, start_node_scale);
                self.scene_revision = self.scene_revision.wrapping_add(1);
            }
            return;
        }

        match gesture {
            Gesture::PanCanvas { .. } => {}
            Gesture::Map2dPan {
                layer_id, dragged, ..
            } => {
                if !dragged {
                    self.pointer_pos = Some([x, y]);
                    self.clicked_this_frame = true;
                    self.map2d_click_pos = Some([x, y]);
                    let now_ms = self.last_tick_ms;
                    let is_double = self.map2d_last_click.as_ref().is_some_and(
                        |(prev_id, prev_pt, prev_ms)| {
                            prev_id == &layer_id
                                && (now_ms - *prev_ms).abs() <= 420.0
                                && (x - prev_pt[0]).hypot(y - prev_pt[1]) <= 10.0
                        },
                    );
                    if is_double {
                        self.map2d_double_clicked_this_frame = true;
                        self.map2d_last_click = None;
                    } else {
                        self.map2d_last_click = Some((layer_id, [x, y], now_ms));
                    }
                    self.dirty_draw = true;
                }
            }
            Gesture::EmbeddedOrbit3D {
                layer_id,
                sub_rect,
                moved,
                ..
            } => {
                if moved {
                    if self
                        .pending_embedded_wheel_commit
                        .as_ref()
                        .is_some_and(|(id, _)| id == &layer_id)
                    {
                        self.pending_embedded_wheel_commit = None;
                    }
                    if let Some(board) = self.find_embedded_board(&layer_id) {
                        self.outgoing_events.push(CanvasEvent::CameraChanged {
                            position: board.camera.position,
                            target: board.camera.target,
                            commit: true,
                        });
                    }
                } else if self.is_runtime_board() {
                    self.pointer_pos = Some([x, y]);
                    self.clicked_this_frame = true;
                    self.dirty_draw = true;
                    self.marker_click_pos = Some([x, y]);
                    if self.marker_at(&layer_id, x, y).is_some() {
                        // The overlay emits the sub-item click. Do not also pick the model behind it.
                        return;
                    }
                    let hit = self.find_embedded_board(&layer_id).and_then(|board| {
                        let proj = self.embedded_projection_params(
                            &layer_id,
                            board,
                            [sub_rect[2], sub_rect[3]],
                        );
                        let (ro, rd) =
                            Self::viewport_ray_for_rect(sub_rect, board.camera, &proj, x, y)?;
                        Self::pick_embedded_object_with_bounds(
                            board,
                            &self.node_world_bounds,
                            ro,
                            rd,
                            false,
                        )
                        .or_else(|| {
                            board
                                .twin_scene_doc
                                .as_ref()
                                .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                        })
                    });
                    if let Some((node_id, hit_point, _, monomer_id)) = hit {
                        let still_selected =
                            self.apply_embedded_v2_node_selection(&layer_id, &node_id);
                        self.embedded.selected_monomer_id = if still_selected {
                            monomer_id.clone()
                        } else {
                            None
                        };
                        self.pending_fx_clicks.push((0, Some(node_id.clone())));
                        self.reopen_node_popups(&node_id);
                        self.dirty_draw = true;
                        self.outgoing_events.push(CanvasEvent::ObjectClicked {
                            layer_id: layer_id.clone(),
                            node_id: node_id.clone(),
                            hit_point: Some(hit_point),
                            button: Some(0),
                            monomer_id,
                        });
                        let sel_ids = self.embedded_selection_for(&layer_id);
                        self.outgoing_events.push(CanvasEvent::LayerSelected {
                            layer_id,
                            node_id: self.embedded.selected_node_id.clone(),
                            ids: sel_ids,
                        });
                    } else {
                        self.pending_fx_clicks.push((0, None));
                        self.embedded.selected_monomer_id = None;
                        let had_node = self.embedded.selected_node_id.take().is_some()
                            || !self.embedded.selected_node_ids.is_empty();
                        self.embedded.selected_node_ids.clear();
                        if had_node {
                            self.dirty_draw = true;
                            self.outgoing_events.push(CanvasEvent::LayerSelected {
                                layer_id,
                                node_id: None,
                                ids: Vec::new(),
                            });
                        }
                    }
                } else if !self.dismissed_popups.is_empty()
                    && let Some((node_id, ..)) =
                        self.find_embedded_board(&layer_id).and_then(|board| {
                            let proj = self.embedded_projection_params(
                                &layer_id,
                                board,
                                [sub_rect[2], sub_rect[3]],
                            );
                            let (ro, rd) =
                                Self::viewport_ray_for_rect(sub_rect, board.camera, &proj, x, y)?;
                            Self::pick_embedded_object_with_bounds(
                                board,
                                &self.node_world_bounds,
                                ro,
                                rd,
                                false,
                            )
                        })
                {
                    self.reopen_node_popups(&node_id);
                    self.dirty_draw = true;
                }
            }
            Gesture::EmbeddedPan3D {
                layer_id,
                moved,
                button,
                ..
            } => {
                if moved {
                    if self
                        .pending_embedded_wheel_commit
                        .as_ref()
                        .is_some_and(|(id, _)| id == &layer_id)
                    {
                        self.pending_embedded_wheel_commit = None;
                    }
                    if let Some(board) = self.find_embedded_board(&layer_id) {
                        self.outgoing_events.push(CanvasEvent::CameraChanged {
                            position: board.camera.position,
                            target: board.camera.target,
                            commit: true,
                        });
                    }
                } else if button == 2 {
                    self.pending_fx_clicks.push((2, None));
                    let had_node = self.embedded.selected_node_id.take().is_some()
                        || !self.embedded.selected_node_ids.is_empty();
                    self.embedded.selected_node_ids.clear();
                    let had_mono = self.embedded.selected_monomer_id.take().is_some();
                    if had_node || had_mono {
                        self.outgoing_events.push(CanvasEvent::LayerSelected {
                            layer_id,
                            node_id: None,
                            ids: Vec::new(),
                        });
                    }
                    self.dirty_draw = true;
                }
            }
            Gesture::Move2D { moved, items, .. } if moved => {
                self.editor_last_click = None;
                self.editor_outline_map_click = None;
                if items.len() == 1 {
                    let id = &items[0].0;
                    if let Some(layer) = self.doc.active_board.layers.iter().find(|l| &l.id == id) {
                        self.outgoing_events
                            .push(CanvasEvent::LayerTransformCommitted {
                                id: id.clone(),
                                center: layer.center,
                                size: layer.size,
                                rotation_deg: None,
                                rotation_euler: None,
                                label: "移动组件".into(),
                            });
                    }
                } else if items.len() > 1 {
                    let moves: Vec<LayerMove> = items
                        .iter()
                        .filter_map(|(id, ..)| {
                            self.doc
                                .active_board
                                .layers
                                .iter()
                                .find(|l| &l.id == id)
                                .map(|l| LayerMove {
                                    id: l.id.clone(),
                                    center: l.center,
                                })
                        })
                        .collect();
                    if !moves.is_empty() {
                        self.outgoing_events.push(CanvasEvent::MultiMoveCommitted {
                            moves,
                            label: "移动多个组件".into(),
                        });
                    }
                }
            }
            Gesture::Move2D { moved: false, .. } => {
                if let Some((map_id, was_already_selected, hit_back_btn)) =
                    self.editor_outline_map_click.take()
                {
                    let now_ms = self.last_tick_ms;
                    let is_double = self.map2d_last_click.as_ref().is_some_and(
                        |(prev_id, prev_pt, prev_ms)| {
                            prev_id == &map_id
                                && (now_ms - *prev_ms).abs() <= 420.0
                                && (x - prev_pt[0]).hypot(y - prev_pt[1]) <= 10.0
                        },
                    );
                    if is_double {
                        self.map2d_last_click = None;
                    } else {
                        self.map2d_last_click = Some((map_id.clone(), [x, y], now_ms));
                    }
                    if hit_back_btn || was_already_selected || is_double {
                        self.overlay.hovered_id = Some(map_id);
                        self.pointer_pos = Some([x, y]);
                        self.clicked_this_frame = true;
                        self.map2d_click_pos = Some([x, y]);
                        self.map2d_double_clicked_this_frame = is_double;
                        self.dirty_draw = true;
                    }
                }
            }
            Gesture::Resize2D { id, moved, .. } if moved => {
                if let Some(layer) = self.doc.active_board.layers.iter().find(|l| l.id == id) {
                    self.outgoing_events
                        .push(CanvasEvent::LayerTransformCommitted {
                            id,
                            center: layer.center,
                            size: layer.size,
                            rotation_deg: None,
                            rotation_euler: None,
                            label: "调整组件尺寸".into(),
                        });
                }
            }
            Gesture::Marquee2D { start, current } => {
                let min_x = start[0].min(current[0]);
                let min_y = start[1].min(current[1]);
                let max_x = start[0].max(current[0]);
                let max_y = start[1].max(current[1]);
                if (max_x - min_x) > 4.0 || (max_y - min_y) > 4.0 {
                    let transform = self.last_transform;
                    let tl = transform.viewport_to_board_point(min_x, min_y);
                    let br = transform.viewport_to_board_point(max_x, max_y);
                    let marquee_board = Rect2D::new(
                        tl[0],
                        tl[1],
                        (br[0] - tl[0]).max(1.0),
                        (br[1] - tl[1]).max(1.0),
                    );
                    let bw = self.doc.active_board.settings.width_px;
                    let bh = self.doc.active_board.settings.height_px;
                    let selected: Vec<String> = self
                        .doc
                        .active_board
                        .layers
                        .iter()
                        .filter(|l| {
                            !digitaltwin_scene::is_layer_effectively_hidden(
                                l,
                                &self.doc.active_board.layers,
                            ) && !l.locked
                                && !l.widget_config.mouse_through
                        })
                        .filter(|l| layer_rect_on_board(l, bw, bh).intersects(marquee_board))
                        .map(|l| l.id.clone())
                        .collect();
                    if selected != self.doc.selected_ids {
                        self.doc.selected_ids = selected;
                        self.outgoing_events.push(CanvasEvent::SelectionChanged {
                            ids: self.doc.selected_ids.clone(),
                        });
                    }
                }
            }
            Gesture::Orbit3D {
                moved,
                click_action,
                ..
            } => {
                if moved {
                    self.pending_scene_wheel_commit_sec = None;
                    self.outgoing_events.push(CanvasEvent::CameraChanged {
                        position: self.doc.active_board.camera.position,
                        target: self.doc.active_board.camera.target,
                        commit: true,
                    });
                } else if self.doc.active_board.view == SceneView::Scene
                    && self.doc.mode != RenderMode::Editor
                {
                    self.pointer_pos = Some([x, y]);
                    self.clicked_this_frame = true;
                    self.dirty_draw = true;
                    self.marker_click_pos = Some([x, y]);
                    if self.marker_at("", x, y).is_some() {
                        return;
                    }
                    if let Some((ro, rd)) = self.viewport_ray(x, y)
                        && let Some((node_id, hit_point, _, monomer_id)) =
                            self.pick_3d_v2_node(ro, rd).or_else(|| {
                                self.active_twin_settings()
                                    .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                            })
                    {
                        let still_selected = self.apply_runtime_v2_node_selection(&node_id);
                        self.scene_selected_monomer_id = if still_selected {
                            monomer_id.clone()
                        } else {
                            None
                        };
                        self.pending_fx_clicks.push((0, Some(node_id.clone())));
                        self.reopen_node_popups(&node_id);
                        self.dirty_draw = true;
                        self.outgoing_events.push(CanvasEvent::ObjectClicked {
                            layer_id: String::new(),
                            node_id: node_id.clone(),
                            hit_point: Some(hit_point),
                            button: Some(0),
                            monomer_id,
                        });
                        self.outgoing_events.push(CanvasEvent::LayerSelected {
                            layer_id: String::new(),
                            node_id: self.scene_selected_node_id.clone(),
                            ids: self.scene_selection_ids(),
                        });
                    } else {
                        self.pending_fx_clicks.push((0, None));
                        let had_node = self.scene_selected_node_id.take().is_some()
                            || !self.scene_selected_node_ids.is_empty();
                        self.scene_selected_node_ids.clear();
                        self.map3d_legend_bucket = None;
                        let had_mono = self.scene_selected_monomer_id.take().is_some();
                        if had_node || had_mono {
                            self.dirty_draw = true;
                            self.outgoing_events.push(CanvasEvent::LayerSelected {
                                layer_id: String::new(),
                                node_id: None,
                                ids: Vec::new(),
                            });
                        }
                    }
                } else {
                    let is_alt_orbit = matches!(click_action, OrbitClickAction::AltOrbit);
                    let v2_hit = if self.doc.active_board.view == SceneView::Scene && !is_alt_orbit
                    {
                        self.viewport_ray(x, y).and_then(|(ro, rd)| {
                            self.pick_3d_v2_node(ro, rd).or_else(|| {
                                self.active_twin_settings()
                                    .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                            })
                        })
                    } else {
                        None
                    };
                    self.pending_fx_clicks
                        .push((0, v2_hit.as_ref().map(|(nid, ..)| nid.clone())));
                    if self.doc.mode == RenderMode::Editor {
                        if self.doc.active_board.view == SceneView::Scene && !is_alt_orbit {
                            self.pointer_pos = Some([x, y]);
                            self.clicked_this_frame = true;
                            self.dirty_draw = true;
                        }
                        match click_action {
                            OrbitClickAction::AltOrbit | OrbitClickAction::None => {}
                            OrbitClickAction::ClearSelection => {
                                if !self.doc.selected_ids.is_empty() {
                                    self.doc.selected_ids.clear();
                                    self.outgoing_events
                                        .push(CanvasEvent::SelectionChanged { ids: Vec::new() });
                                }
                                let had_node = self.scene_selected_node_id.take().is_some()
                                    || !self.scene_selected_node_ids.is_empty();
                                self.scene_selected_node_ids.clear();
                                self.map3d_legend_bucket = None;
                                let had_mono = self.scene_selected_monomer_id.take().is_some();
                                if had_node || had_mono {
                                    self.dirty_draw = true;
                                }
                            }
                            OrbitClickAction::Select { id, toggle } => {
                                if toggle {
                                    if let Some(pos) =
                                        self.doc.selected_ids.iter().position(|cur| cur == &id)
                                    {
                                        self.doc.selected_ids.remove(pos);
                                    } else {
                                        self.doc.selected_ids.push(id);
                                    }
                                } else {
                                    self.doc.selected_ids = vec![id];
                                }
                                let had_node = self.scene_selected_node_id.take().is_some()
                                    || !self.scene_selected_node_ids.is_empty();
                                self.scene_selected_node_ids.clear();
                                self.map3d_legend_bucket = None;
                                let had_mono = self.scene_selected_monomer_id.take().is_some();
                                if had_node || had_mono {
                                    self.dirty_draw = true;
                                }
                                self.outgoing_events.push(CanvasEvent::SelectionChanged {
                                    ids: self.doc.selected_ids.clone(),
                                });
                            }
                            OrbitClickAction::SelectV2 { id, toggle } => {
                                let prev_selected = self.doc.selected_ids.clone();
                                let scene_exclusive =
                                    self.doc.active_board.twin_scene_doc.as_ref().is_some_and(
                                        |d| d.scene_settings.child_selection_exclusive,
                                    );
                                if toggle && !scene_exclusive {
                                    if let Some(pos) =
                                        self.doc.selected_ids.iter().position(|cur| cur == &id)
                                    {
                                        self.doc.selected_ids.remove(pos);
                                    } else {
                                        self.doc.selected_ids.push(id.clone());
                                    }
                                } else if toggle && scene_exclusive {
                                    if self.doc.selected_ids.iter().any(|cur| cur == &id) {
                                        self.doc.selected_ids.clear();
                                    } else {
                                        self.doc.selected_ids = vec![id.clone()];
                                    }
                                } else {
                                    self.doc.selected_ids = vec![id.clone()];
                                }
                                if self.doc.selected_ids != prev_selected {
                                    self.outgoing_events.push(CanvasEvent::SelectionChanged {
                                        ids: self.doc.selected_ids.clone(),
                                    });
                                }
                                let is_selected =
                                    !toggle || self.doc.selected_ids.iter().any(|cur| cur == &id);
                                if is_selected {
                                    if let Some((node_id, hit_point, _, monomer_id)) =
                                        v2_hit.filter(|(nid, ..)| nid == &id)
                                    {
                                        self.scene_selected_node_id = Some(node_id.clone());
                                        self.scene_selected_node_ids = vec![node_id.clone()];
                                        self.scene_selected_monomer_id = monomer_id.clone();
                                        self.reopen_node_popups(&node_id);
                                        self.dirty_draw = true;
                                        self.outgoing_events.push(CanvasEvent::ObjectClicked {
                                            layer_id: String::new(),
                                            node_id: node_id.clone(),
                                            hit_point: Some(hit_point),
                                            button: Some(0),
                                            monomer_id,
                                        });
                                        self.outgoing_events.push(CanvasEvent::LayerSelected {
                                            layer_id: String::new(),
                                            node_id: Some(node_id.clone()),
                                            ids: vec![node_id],
                                        });
                                    } else {
                                        self.scene_selected_node_id = Some(id.clone());
                                        self.scene_selected_node_ids = vec![id.clone()];
                                        self.scene_selected_monomer_id = None;
                                        self.dirty_draw = true;
                                        self.outgoing_events.push(CanvasEvent::LayerSelected {
                                            layer_id: String::new(),
                                            node_id: Some(id.clone()),
                                            ids: vec![id],
                                        });
                                    }
                                } else {
                                    self.scene_selected_node_id =
                                        self.doc.selected_ids.last().cloned();
                                    self.scene_selected_node_ids =
                                        self.scene_selected_node_id.iter().cloned().collect();
                                    self.scene_selected_monomer_id = None;
                                    self.dirty_draw = true;
                                    self.outgoing_events.push(CanvasEvent::LayerSelected {
                                        layer_id: String::new(),
                                        node_id: self.scene_selected_node_id.clone(),
                                        ids: self.doc.selected_ids.clone(),
                                    });
                                }
                            }
                        }
                    }
                }
            }
            Gesture::Pan3D { moved, button, .. } => {
                if moved {
                    self.pending_scene_wheel_commit_sec = None;
                    self.outgoing_events.push(CanvasEvent::CameraChanged {
                        position: self.doc.active_board.camera.position,
                        target: self.doc.active_board.camera.target,
                        commit: true,
                    });
                } else if button == 2 {
                    self.pending_fx_clicks.push((2, None));
                    let _ = self.scene_selected_node_id.take();
                    self.scene_selected_node_ids.clear();
                    self.map3d_legend_bucket = None;
                    let _ = self.scene_selected_monomer_id.take();
                    self.dirty_draw = true;
                }
            }
            Gesture::Gizmo3D {
                id,
                mode,
                handle,
                moved,
                ..
            } if moved => {
                let is_rotate = handle.rotate_axis().is_some();
                let label = if is_rotate {
                    "旋转 3D 模型"
                } else {
                    match mode {
                        GizmoMode::Translate => "移动 3D 模型",
                        GizmoMode::Rotate => "旋转 3D 模型",
                        GizmoMode::Scale => "缩放 3D 模型",
                        GizmoMode::Orbit => "调整 3D 模型",
                    }
                };
                if let Some(layer) = self.doc.active_board.layers.iter().find(|l| l.id == id) {
                    let rot_xyz = [
                        layer.style.rotate_x_deg,
                        layer.style.rotation_deg,
                        layer.style.rotate_y_deg,
                    ];
                    self.outgoing_events
                        .push(CanvasEvent::LayerTransformCommitted {
                            id,
                            center: layer.center,
                            size: layer.size,
                            rotation_deg: is_rotate.then_some(layer.style.rotation_deg),
                            rotation_euler: is_rotate.then_some(rot_xyz),
                            label: label.into(),
                        });
                } else if let Some(node) = self.find_paired_twin_node(&id) {
                    let center = node.position;
                    let size = Self::v2_node_aabb_size(node);
                    let rot_xyz = node.rotation_deg;
                    self.outgoing_events
                        .push(CanvasEvent::LayerTransformCommitted {
                            id,
                            center,
                            size,
                            rotation_deg: is_rotate.then_some(rot_xyz[1]),
                            rotation_euler: is_rotate.then_some(rot_xyz),
                            label: label.into(),
                        });
                } else if let Some(cam) = self.find_transformable_camera(&id) {
                    let center = cam.pose.position;
                    let rot_xyz = Self::camera_euler_deg(cam);
                    let cam_label = if is_rotate {
                        "旋转相机"
                    } else {
                        "移动相机"
                    };
                    self.outgoing_events
                        .push(CanvasEvent::LayerTransformCommitted {
                            id,
                            center,
                            size: [1.0, 1.0, 1.0],
                            rotation_deg: is_rotate.then_some(rot_xyz[1]),
                            rotation_euler: is_rotate.then_some(rot_xyz),
                            label: cam_label.into(),
                        });
                }
            }
            Gesture::Gizmo3D { moved: false, .. }
                if self.doc.active_board.view == SceneView::Scene =>
            {
                let v2_hit = self.viewport_ray(x, y).and_then(|(ro, rd)| {
                    self.pick_3d_v2_node(ro, rd).or_else(|| {
                        self.active_twin_settings()
                            .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                    })
                });
                self.pending_fx_clicks
                    .push((0, v2_hit.as_ref().map(|(nid, ..)| nid.clone())));
                if self.doc.mode == RenderMode::Editor {
                    self.pointer_pos = Some([x, y]);
                    self.clicked_this_frame = true;
                    self.dirty_draw = true;
                }
            }
            _ => {}
        }
    }

    /// Clears hover/pointer state when cursor leaves the canvas.
    pub fn pointer_leave(&mut self) {
        self.primary_pointer_down = false;
        self.pointer_pos = None;
        self.last_pointer_pos = None;
        self.chart_hit_synced_pos = None;
        self.overlay.hovered_id = None;
        self.overlay.hovered_drag_bar_id = None;
        self.hovered_gizmo = None;
        self.hovered_hud = None;
        self.runtime_press = None;
        if let Some(id) = self.runtime_hovered_layer.take() {
            self.emit_layer_interaction(id, "layer-mouseleave");
        }
        if let Some(old_id) = self.embedded.hovered_node_id.take() {
            let old_mono = self.embedded.hovered_monomer_id.take();
            if let Some(layer_id) = self.embedded.active_layer_id.clone() {
                self.outgoing_events.push(CanvasEvent::ObjectHoverLeave {
                    layer_id,
                    node_id: old_id,
                    monomer_id: old_mono,
                });
            }
        } else {
            self.embedded.hovered_monomer_id = None;
        }
        if let Some(old_id) = self.scene_hovered_node_id.take() {
            let old_mono = self.scene_hovered_monomer_id.take();
            self.outgoing_events.push(CanvasEvent::ObjectHoverLeave {
                layer_id: String::new(),
                node_id: old_id,
                monomer_id: old_mono,
            });
        } else {
            self.scene_hovered_monomer_id = None;
        }
        self.dirty_draw = true;
    }

    fn complete_runtime_click(&mut self, id: String, x: f32, y: f32) {
        const DOUBLE_CLICK_INTERVAL_MS: f64 = 500.0;
        let time = self.last_tick_ms;
        let is_double =
            self.runtime_last_click
                .take()
                .is_some_and(|(old_id, position, previous_time)| {
                    old_id == id
                        && !pointer_dragged(position, x, y)
                        && (0.0..=DOUBLE_CLICK_INTERVAL_MS).contains(&(time - previous_time))
                });
        self.emit_layer_interaction(id.clone(), "layer-click");
        let hit_fresh = self
            .chart_hit_synced_pos
            .is_some_and(|p| (p[0] - x).abs() < 0.5 && (p[1] - y).abs() < 0.5);
        let element_hit = if hit_fresh {
            self.chart_interactions
                .get(&id)
                .and_then(digitaltwin_charts::paint::ChartInteraction::last_hit)
                .cloned()
        } else if let Some(chart) = self.charts.get(&id)
            && let Some((hit_id, rect, local_pos)) = self.runtime_layer_hit(x, y)
            && hit_id == id
        {
            let ctx = egui::Context::default();
            let mut probe = self
                .chart_interactions
                .get(&id)
                .cloned()
                .unwrap_or_default();
            let elapsed = probe.animation_elapsed(
                chart,
                ((self.last_tick_ms - self.started_at_ms) / 1000.0).max(0.0),
            );
            let unix_seconds = self.last_tick_ms / 1000.0;
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(egui::LayerId::background());
            digitaltwin_charts::paint::draw_interactive(
                &painter,
                chart,
                rect,
                digitaltwin_charts::paint::ChartPointer {
                    position: Some(local_pos),
                    pressed: false,
                    origin: Some(local_pos),
                    held: false,
                },
                &mut probe,
                digitaltwin_charts::paint::ChartTime {
                    elapsed,
                    unix_seconds,
                },
                Some(&self.textures),
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            probe.last_hit().cloned()
        } else {
            None
        };
        if let Some(hit) = element_hit {
            self.outgoing_events.push(CanvasEvent::ChartElementClicked {
                layer_id: id.clone(),
                series_index: hit.series_index as i32,
                data_index: hit.data_index as i32,
                category: hit.category,
                value: Some(hit.value),
            });
        }
        if is_double {
            // 媒体滚轮缩放：双击复位
            if self.media.contains_key(&id)
                && let Some(view) = self.media_views.get_mut(&id)
            {
                *view = digitaltwin_media::paint::MediaViewState::default();
                self.dirty_draw = true;
            }
            self.emit_layer_interaction(id, "layer-dblclick");
        } else {
            self.runtime_last_click = Some((id, [x, y], time));
        }
    }

    /// 指针命中的开启了滚轮缩放的媒体图层（覆盖前景/主/背景三层看板，`DEF-BOARD-08`）。
    fn media_zoom_hit(&self, x: f32, y: f32) -> Option<String> {
        let id = self.runtime_layer_at(x, y)?;
        let media = self.media.get(id)?;
        if !media.allow_zoom {
            return None;
        }
        [
            self.doc.foreboard.as_ref(),
            Some(&self.doc.active_board),
            self.doc.backboard.as_ref(),
        ]
        .into_iter()
        .flatten()
        .find_map(|board| {
            board
                .layers
                .iter()
                .find(|l| l.id == id)
                .map(|l| l.id.clone())
        })
    }

    /// Runtime pointer hit-test for pure-Rust 2D GIS/outline map layers across all board stacks.
    fn map2d_layer_hit(&self, x: f32, y: f32) -> Option<String> {
        let id = self.runtime_layer_at(x, y)?;
        for board in [
            self.doc.foreboard.as_ref(),
            Some(&self.doc.active_board),
            self.doc.backboard.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(layer) = board.layers.iter().find(|l| l.id == id) {
                return (layer.category == digitaltwin_scene::WidgetCategory::Map)
                    .then(|| layer.id.clone());
            }
        }
        None
    }

    fn editing_map2d_contains(
        &self,
        layer_id: &str,
        x: f32,
        y: f32,
        transform: ArtboardTransform,
    ) -> bool {
        for board in [
            self.doc.foreboard.as_ref(),
            Some(&self.doc.active_board),
            self.doc.backboard.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(layer) = board.layers.iter().find(|l| l.id == layer_id) {
                if layer.category != digitaltwin_scene::WidgetCategory::Map
                    || digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
                {
                    return false;
                }
                let rect = transform.board_rect_to_viewport(layer_rect_on_board(
                    layer,
                    board.settings.width_px,
                    board.settings.height_px,
                ));
                let [local_x, local_y] = rotate_point_around(
                    x,
                    y,
                    rect.center_x(),
                    rect.center_y(),
                    -layer.style.rotation_deg.to_radians(),
                );
                return rect.contains(local_x, local_y);
            }
        }
        false
    }

    pub(crate) fn is_runtime_board(&self) -> bool {
        self.doc.mode != RenderMode::Editor && self.doc.active_board.view == SceneView::Board
    }

    fn runtime_layer_at(&self, x: f32, y: f32) -> Option<&str> {
        self.runtime_layer_hit(x, y).map(|(id, _, _)| id)
    }

    fn runtime_layer_hit(&self, x: f32, y: f32) -> Option<(&str, Rect, Pos2)> {
        if self.doc.mode == RenderMode::Editor
            || self.doc.transition.is_some()
            || !(0.0..=self.viewport_size[0]).contains(&x)
            || !(0.0..=self.viewport_size[1]).contains(&y)
        {
            return None;
        }
        let transform = self.last_transform;
        let [board_x, board_y] = transform.viewport_to_board_point(x, y);
        let active = &self.doc.active_board;
        if !(0.0..=active.settings.width_px).contains(&board_x)
            || !(0.0..=active.settings.height_px).contains(&board_y)
        {
            return None;
        }
        let fore = (self.doc.active_role != ActiveRole::Fore)
            .then_some(self.doc.foreboard.as_ref())
            .flatten();
        // On 3D sub-boards (`SceneView::Scene`), still hit-test non-passthrough `foreboard`
        // layers so persistent overlay navigation buttons remain clickable above the 3D scene.
        let is_2d_board = active.view == SceneView::Board;
        let back = (is_2d_board && self.doc.active_role != ActiveRole::Back)
            .then_some(self.doc.backboard.as_ref())
            .flatten();
        let active_opt = is_2d_board.then_some(active);
        for board in [fore, active_opt, back].into_iter().flatten() {
            for layer in board.layers.iter().rev() {
                if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
                    || layer.style.opacity <= 0.005
                    || layer.widget_config.mouse_through
                    || self.kits.get(&layer.id).is_some_and(|k| k.pass_through)
                {
                    continue;
                }
                let rect = transform.board_rect_to_viewport(layer_rect_on_board(
                    layer,
                    board.settings.width_px,
                    board.settings.height_px,
                ));
                let [local_x, local_y] = rotate_point_around(
                    x,
                    y,
                    rect.center_x(),
                    rect.center_y(),
                    -layer.style.rotation_deg.to_radians(),
                );
                let viewport = Rect::from_min_size(pos2(rect.x, rect.y), vec2(rect.w, rect.h));
                let local_pt = pos2(local_x, local_y);
                let hit = if let Some(media) = self.media.get(&layer.id) {
                    let draw_rect = digitaltwin_widgets::components::foreshorten_3d_rect(
                        viewport,
                        layer.style.rotate_x_deg,
                        layer.style.rotate_y_deg,
                    );
                    draw_rect.contains(local_pt)
                        || digitaltwin_media::paint::hit_test_outside_controls(
                            media,
                            draw_rect,
                            transform.scale_x,
                            local_pt,
                        )
                        || (self.kits.contains_key(&layer.id) && viewport.contains(local_pt))
                } else {
                    viewport.contains(local_pt)
                };
                if hit {
                    return Some((&layer.id, viewport, local_pt));
                }
            }
        }
        None
    }

    fn emit_layer_interaction(&mut self, layer_id: String, kind: &str) {
        self.outgoing_events.push(CanvasEvent::WidgetInteraction {
            layer_id,
            kind: kind.to_owned(),
            value: String::new(),
        });
    }

    /// Handles mouse wheel zoom/pan/dolly.
    pub fn wheel(&mut self, x: f32, y: f32, dx: f32, dy: f32, ctrl: bool, shift: bool) {
        self.chart_hit_synced_pos = None;
        self.dirty_draw = true;

        if self.doc.active_board.view == SceneView::Scene {
            self.dolly_camera(dy);
            self.pending_scene_wheel_commit_sec = Some(0.18);
            self.outgoing_events.push(CanvasEvent::CameraChanged {
                position: self.doc.active_board.camera.position,
                target: self.doc.active_board.camera.target,
                commit: false,
            });
            return;
        }

        if self.doc.mode != RenderMode::Editor {
            if let Some((layer_id, _)) = self.interactive_embedded_at(x, y)
                && let Some(cam) = self.dolly_embedded_camera(&layer_id, dy)
            {
                self.outgoing_events.push(CanvasEvent::CameraChanged {
                    position: cam.position,
                    target: cam.target,
                    commit: true,
                });
                return;
            }
            // 媒体滚轮缩放（allow_zoom，指针中心，0.25..8）
            if let Some(id) = self.media_zoom_hit(x, y) {
                let factor = (-dy * 0.0025).exp();
                let view = self.media_views.entry(id).or_default();
                view.zoom = (view.zoom.max(1.0) * factor).clamp(0.25, 8.0);
                self.dirty_draw = true;
                return;
            }
            #[cfg(feature = "map2d")]
            if let Some(map_id) = self.map2d_layer_hit(x, y) {
                let zoom_delta = (-f64::from(dy) * 0.003).clamp(-1.5, 1.5);
                self.map2d.zoom_layer(&map_id, zoom_delta, Some(pos2(x, y)));
                self.dirty_draw = true;
                return;
            }
            if matches!(
                self.doc.active_board.settings.display_mode,
                DisplayMode::Cover | DisplayMode::Original
            ) {
                self.doc.pan_offset[0] -= if shift { dy } else { dx };
                self.doc.pan_offset[1] -= if shift { 0.0 } else { dy };
                self.recompute_transform(true);
            }
            return;
        }

        #[cfg(feature = "map2d")]
        if let Some(edit_id) = self.map2d_editing_layer_id.clone()
            && self.editing_map2d_contains(&edit_id, x, y, self.last_transform)
            && !ctrl
        {
            let zoom_delta = (-f64::from(dy) * 0.003).clamp(-1.5, 1.5);
            self.map2d
                .zoom_layer(&edit_id, zoom_delta, Some(pos2(x, y)));
            self.dirty_draw = true;
            return;
        }

        if ctrl {
            let old_t = self.recompute_transform(false);
            let old_scale = old_t.scale_x.max(0.03);
            let factor = (-dy * 0.0025).exp();
            let next_percent =
                ((old_scale * 100.0 * factor).clamp(5.0, 400.0) * 100.0).round() / 100.0;
            let next_scale = next_percent / 100.0;

            // Zoom anchored around cursor `(x, y)`.
            let bx = (x - old_t.origin_x) / old_scale;
            let by = (y - old_t.origin_y) / old_scale;
            let next_ox = x - bx * next_scale;
            let next_oy = y - by * next_scale;
            let bw = self.doc.active_board.settings.width_px;
            let bh = self.doc.active_board.settings.height_px;
            let base_ox = (self.viewport_size[0] - bw * next_scale) * 0.5;
            let base_oy = (self.viewport_size[1] - bh * next_scale) * 0.5;
            self.doc.zoom = ZoomMode::Percent(next_percent);
            self.doc.pan_offset = [next_ox - base_ox, next_oy - base_oy];
            self.recompute_transform(true);
        } else if let Some((layer_id, _)) = self
            .editor_selected_embedded_at(x, y)
            .or_else(|| self.editor_embedded_body_at(x, y))
        {
            if let Some(cam) = self.dolly_embedded_camera(&layer_id, dy) {
                self.pending_embedded_wheel_commit = Some((layer_id, 0.18));
                self.outgoing_events.push(CanvasEvent::CameraChanged {
                    position: cam.position,
                    target: cam.target,
                    commit: false,
                });
            }
        } else {
            let t = self.recompute_transform(false);
            let bw = self.doc.active_board.settings.width_px;
            let bh = self.doc.active_board.settings.height_px;
            let can_scroll_x = bw * t.scale_x > self.viewport_size[0] + 0.5;
            let can_scroll_y = bh * t.scale_y > self.viewport_size[1] + 0.5;
            let pan_dx = if shift {
                if can_scroll_x { dy } else { 0.0 }
            } else if can_scroll_x {
                dx
            } else {
                0.0
            };
            let pan_dy = if shift || !can_scroll_y { 0.0 } else { dy };
            if pan_dx.abs() > 0.0 || pan_dy.abs() > 0.0 {
                self.doc.pan_offset[0] -= pan_dx;
                self.doc.pan_offset[1] -= pan_dy;
                self.recompute_transform(true);
            }
        }
    }

    /// Converts runtime widget clicks from `digitaltwin-widgets` into `CanvasEvent`s.
    pub fn push_widget_feedback(&mut self, feedback: Vec<WidgetClickFeedback>) {
        for item in feedback {
            if let Some(layer) = self
                .doc
                .active_board
                .layers
                .iter_mut()
                .find(|l| l.id == item.layer_id)
            {
                match item.kind.as_str() {
                    "tab" | "select" => {
                        if let Ok(idx) = item.value.parse::<usize>() {
                            layer.widget_config.active_option = idx;
                        }
                    }
                    "switch" => {
                        layer.widget_config.checked = item.value == "true";
                    }
                    _ => {}
                }
            }
            self.outgoing_events.push(CanvasEvent::WidgetInteraction {
                layer_id: item.layer_id,
                kind: item.kind,
                value: item.value,
            });
            self.dirty_draw = true;
        }
    }

    /// Returns pointer in egui Pos2 if present.
    #[must_use]
    pub fn pointer_pos2(&self) -> Option<Pos2> {
        self.pointer_pos.map(|[x, y]| pos2(x, y))
    }

    pub(crate) fn chart_pointer_press(&mut self) -> Option<(String, Pos2)> {
        let gesture = self.chart_gesture.as_ref()?;
        let press = (gesture.layer.clone(), gesture.origin);
        if gesture.released {
            self.chart_gesture = None;
        }
        Some(press)
    }

    /// Recomputes artboard viewport transform and optionally emits `ViewportChanged`.
    pub fn recompute_transform(&mut self, force_emit: bool) -> ArtboardTransform {
        let s = &self.doc.active_board.settings;
        let t = compute_artboard_viewport(
            self.viewport_size,
            [s.width_px, s.height_px],
            self.doc.mode,
            s.display_mode,
            self.doc.zoom,
            self.doc.pan_offset,
        );
        self.last_transform = t;
        let zoom_is_fit = matches!(self.doc.zoom, ZoomMode::Fit);
        let zoom_percent = match self.doc.zoom {
            ZoomMode::Fit => t.fit_percent,
            ZoomMode::Percent(p) => p,
        };
        let key = (
            (t.origin_x * 10.0).round(),
            (t.origin_y * 10.0).round(),
            (t.scale_x * 1000.0).round(),
            (t.scale_y * 1000.0).round(),
            (t.fit_percent * 100.0).round(),
            zoom_is_fit,
        );
        if force_emit || self.last_emitted_viewport != Some(key) {
            self.last_emitted_viewport = Some(key);
            self.outgoing_events.push(CanvasEvent::ViewportChanged {
                origin_x: t.origin_x,
                origin_y: t.origin_y,
                scale_x: t.scale_x,
                scale_y: t.scale_y,
                fit_percent: t.fit_percent,
                zoom_percent,
                zoom_is_fit,
            });
        }
        t
    }

    fn is_alt_pressed(&self) -> bool {
        self.input_keys.pressed.contains("AltLeft") || self.input_keys.pressed.contains("AltRight")
    }

    fn pointer_down_3d(
        &mut self,
        x: f32,
        y: f32,
        button: u8,
        _shift: bool,
        ctrl: bool,
        space: bool,
    ) {
        if button == 1 || button == 2 || space {
            self.gesture = Some(Gesture::Pan3D {
                last_pointer: [x, y],
                moved: false,
                button,
            });
            return;
        }
        if button != 0 {
            return;
        }

        // Priority 0: Hit-test `bevy_egui` 3D viewport HUD controls before gizmos or camera orbit.
        if self.doc.mode == RenderMode::Editor {
            let hud_layout = self.hud_3d_layout();
            let pt = pos2(x, y);
            if let Some(action) = hud_layout.hit_test(pt) {
                match action {
                    Hud3DAction::SetMode(mode) => {
                        self.set_gizmo_mode(mode);
                    }
                    Hud3DAction::ToggleSpace => {
                        let next = match self.gizmo_space {
                            GizmoSpace::Global => GizmoSpace::Local,
                            GizmoSpace::Local => GizmoSpace::Global,
                        };
                        self.set_gizmo_space(next);
                    }
                    Hud3DAction::ToggleSnap => {
                        self.set_gizmo_snap(!self.gizmo_snap);
                    }
                    Hud3DAction::FrameSelected => self.frame_selected(),
                    Hud3DAction::ResetTransform => self.reset_selected_transform(),
                    Hud3DAction::SetCameraView(preset) => self.set_camera_view(preset),
                }
                return;
            }
            if hud_layout.contains_pointer(pt) {
                return;
            }
        }

        // Priority 1: Hit-test active 3D transform gizmo handles before picking meshes or orbiting.
        let active_proj = self.active_projection_params(self.viewport_size);
        if self.doc.mode == RenderMode::Editor
            && let Some((sel_id, frame)) = self.active_gizmo_frame()
            && let Some(handle) = hit_test_gizmo(
                [x, y],
                frame,
                self.gizmo_mode,
                self.doc.active_board.camera,
                &active_proj,
                self.viewport_size,
            )
            && let Some(GizmoTargetSnapshot {
                center: start_center,
                node_world_pos: start_node_world_pos,
                size: start_size,
                rot_xyz: start_rot_xyz,
                node_scale: start_node_scale,
                has_paired_node,
                parent_mirrored,
            }) = self.resolve_gizmo_target_snapshot(&sel_id)
        {
            let start_c = Vec3::from_array(start_center);

            let mut start_axis_t = 0.0_f32;
            let mut start_plane_hit = start_c;
            let mut start_angle_rad = 0.0_f32;
            let mut ring_tangent_2d = [
                std::f32::consts::FRAC_1_SQRT_2,
                -std::f32::consts::FRAC_1_SQRT_2,
            ];
            let mut use_screen_tangent = false;
            self.active_axis_dir = None;

            if let Some((ro_arr, rd_arr)) = self.viewport_ray(x, y) {
                let ro = Vec3::from_array(ro_arr);
                let rd = Vec3::from_array(rd_arr).normalize_or_zero();
                match handle {
                    GizmoHandle::AxisX | GizmoHandle::AxisY | GizmoHandle::AxisZ => {
                        let axis_idx = match handle {
                            GizmoHandle::AxisX => 0,
                            GizmoHandle::AxisY => 1,
                            _ => 2,
                        };
                        let axis_dir = frame.axes[axis_idx];
                        self.active_axis_dir = Some(axis_dir);
                        start_axis_t = closest_axis_param(ro, rd, start_c, axis_dir).unwrap_or(0.0);
                    }
                    GizmoHandle::PlaneXY | GizmoHandle::PlaneXZ | GizmoHandle::PlaneYZ => {
                        let normal = match handle {
                            GizmoHandle::PlaneXY => frame.axes[2],
                            GizmoHandle::PlaneXZ => frame.axes[1],
                            _ => frame.axes[0],
                        };
                        start_plane_hit =
                            ray_plane_intersect(ro, rd, start_c, normal).unwrap_or(start_c);
                    }
                    GizmoHandle::RotateX | GizmoHandle::RotateY | GizmoHandle::RotateZ => {
                        let axis_idx = handle.rotate_axis().unwrap_or(1);
                        let (u, v, normal) = frame.ring_basis(axis_idx);
                        let ring_w = frame.ring_points(axis_idx);
                        let cam = self.doc.active_board.camera;
                        let vp = self.viewport_size;
                        let mut best_i = 0_usize;
                        let mut best_d = f32::INFINITY;
                        for (i, pt_w) in ring_w.iter().enumerate() {
                            if let Some(p2) =
                                crate::gizmo::project_world_point(*pt_w, cam, &active_proj, vp)
                            {
                                let d = (p2[0] - x).hypot(p2[1] - y);
                                if d < best_d {
                                    best_d = d;
                                    best_i = i;
                                }
                            }
                        }
                        let n_seg = ring_w.len().max(1);
                        if let (Some(p_prev), Some(p_next)) = (
                            crate::gizmo::project_world_point(
                                ring_w[(best_i + n_seg - 1) % n_seg],
                                cam,
                                &active_proj,
                                vp,
                            ),
                            crate::gizmo::project_world_point(
                                ring_w[(best_i + 1) % n_seg],
                                cam,
                                &active_proj,
                                vp,
                            ),
                        ) {
                            let tx = p_next[0] - p_prev[0];
                            let ty = p_next[1] - p_prev[1];
                            let tlen = tx.hypot(ty);
                            if tlen > 1e-3 {
                                ring_tangent_2d = [tx / tlen, ty / tlen];
                            }
                        }
                        start_angle_rad = (best_i as f32 / n_seg as f32) * std::f32::consts::TAU;

                        if rd.dot(normal).abs() >= 0.12
                            && let Some(hit) = ray_plane_intersect(ro, rd, start_c, normal)
                        {
                            start_plane_hit = hit;
                            let rel = hit - start_c;
                            let ru = rel.dot(u);
                            let rv = rel.dot(v);
                            if ru * ru + rv * rv > 1e-4 {
                                start_angle_rad = rv.atan2(ru);
                            } else {
                                use_screen_tangent = true;
                            }
                        } else {
                            use_screen_tangent = true;
                        }
                    }
                    GizmoHandle::ScaleUniform => {}
                }
            }

            let start_bounds = self.resolve_gizmo_start_bounds(&sel_id, start_center, start_size);
            self.active_gizmo_snap_guides.clear();
            self.active_gizmo = Some(handle);
            self.hovered_gizmo = Some(handle);
            self.gesture = Some(Gesture::Gizmo3D {
                id: sel_id,
                mode: self.gizmo_mode,
                handle,
                frame,
                start_pointer: [x, y],
                start_center,
                start_bounds,
                start_node_world_pos,
                start_size,
                start_rot_xyz,
                start_node_scale,
                has_paired_node,
                parent_mirrored,
                start_axis_t,
                start_plane_hit,
                start_angle_rad,
                ring_tangent_2d,
                use_screen_tangent,
                moved: false,
            });
            return;
        }

        let alt_held = self.is_alt_pressed();

        // Priority 2: Alt+Left-drag explicitly orbits without altering selection.
        if self.doc.mode == RenderMode::Editor && alt_held {
            self.gesture = Some(Gesture::Orbit3D {
                start_pointer: [x, y],
                last_pointer: [x, y],
                moved: false,
                click_action: OrbitClickAction::AltOrbit,
                start_pos: self.doc.active_board.camera.position,
                start_target: self.doc.active_board.camera.target,
            });
            return;
        }

        // Priority 3: Left-drag orbits smoothly without mutating selection on pointer_down;
        // clicking a mesh (<= 4px movement) defers selection to pointer_up.
        let click_action = if self.doc.mode == RenderMode::Editor {
            if let Some((ro, rd)) = self.viewport_ray(x, y) {
                let layer_hit = self.pick_3d_layer(ro, rd, true);
                let v2_editor_hit = (self.doc.active_board.view == SceneView::Scene)
                    .then(|| self.pick_3d_editor_v2_node(ro, rd))
                    .flatten();
                let v2_map3d_editor = (self.doc.active_board.view == SceneView::Scene)
                    .then(|| self.pick_3d_editor_map3d_node(ro, rd))
                    .flatten();
                let v2_cam_editor = (self.doc.active_board.view == SceneView::Scene)
                    .then(|| self.pick_3d_editor_camera_helper(ro, rd))
                    .flatten();

                // Pick the closest clickable 3D target across paired layers, v2-only nodes,
                // 3D Map regions, and 3D Editor camera gizmos / non-main avatars.
                enum BestEditorHit {
                    Layer(String, f32),
                    V2(String, f32),
                }
                let mut best_hit: Option<BestEditorHit> = layer_hit.map(|(hit_idx, dist)| {
                    BestEditorHit::Layer(self.doc.active_board.layers[hit_idx].id.clone(), dist)
                });
                if let Some((paired_layer_id, node_id, dist)) = v2_editor_hit {
                    let replace = match &best_hit {
                        None => true,
                        Some(BestEditorHit::Layer(_, d) | BestEditorHit::V2(_, d)) => {
                            dist + 1e-3 < *d
                        }
                    };
                    if replace {
                        best_hit = Some(match paired_layer_id {
                            Some(layer_id) => BestEditorHit::Layer(layer_id, dist),
                            None => BestEditorHit::V2(node_id, dist),
                        });
                    }
                }
                if let Some((map_id, map_dist)) = v2_map3d_editor {
                    let replace = match &best_hit {
                        None => true,
                        Some(BestEditorHit::Layer(_, d) | BestEditorHit::V2(_, d)) => {
                            map_dist <= *d + 1e-3
                        }
                    };
                    if replace {
                        best_hit = Some(BestEditorHit::V2(map_id, map_dist));
                    }
                }
                if let Some((cam_id, cam_dist)) = v2_cam_editor {
                    let replace = match &best_hit {
                        None => true,
                        Some(BestEditorHit::Layer(_, d) | BestEditorHit::V2(_, d)) => {
                            cam_dist <= *d + 1e-3
                        }
                    };
                    if replace {
                        best_hit = Some(BestEditorHit::V2(cam_id, cam_dist));
                    }
                }

                if let Some(best) = best_hit {
                    match best {
                        BestEditorHit::Layer(hit_id, _) => {
                            if !ctrl
                                && self.doc.selected_ids.len() == 1
                                && self.doc.selected_ids[0] == hit_id
                            {
                                OrbitClickAction::None
                            } else {
                                OrbitClickAction::Select {
                                    id: hit_id,
                                    toggle: ctrl,
                                }
                            }
                        }
                        BestEditorHit::V2(node_id, _) => OrbitClickAction::SelectV2 {
                            id: node_id,
                            toggle: ctrl,
                        },
                    }
                } else if self.doc.active_board.view == SceneView::Scene
                    && let Some((sky_id, ..)) = self
                        .active_twin_settings()
                        .and_then(|doc| Self::pick_sky_background_for_doc(doc, ro, rd))
                {
                    OrbitClickAction::SelectV2 {
                        id: sky_id.clone(),
                        toggle: if sky_id == "__sky__" { false } else { ctrl },
                    }
                } else {
                    OrbitClickAction::ClearSelection
                }
            } else {
                OrbitClickAction::ClearSelection
            }
        } else {
            OrbitClickAction::None
        };

        self.gesture = Some(Gesture::Orbit3D {
            start_pointer: [x, y],
            last_pointer: [x, y],
            moved: false,
            click_action,
            start_pos: self.doc.active_board.camera.position,
            start_target: self.doc.active_board.camera.target,
        });
    }

    fn viewport_ray(&self, x: f32, y: f32) -> Option<([f32; 3], [f32; 3])> {
        let proj = self.active_projection_params(self.viewport_size);
        Self::viewport_ray_for_rect(
            [0.0, 0.0, self.viewport_size[0], self.viewport_size[1]],
            self.doc.active_board.camera,
            &proj,
            x,
            y,
        )
    }

    fn viewport_ray_for_rect(
        rect: [f32; 4],
        cam: CameraPose,
        projection: &CameraProjectionParams,
        x: f32,
        y: f32,
    ) -> Option<([f32; 3], [f32; 3])> {
        unproject_viewport_ray(rect, cam, projection, x, y)
    }

    /// Returns selected IDs for the given embedded `3d-whaletwin*` wrapper layer.
    #[must_use]
    pub fn embedded_selection_for(&self, layer_id: &str) -> Vec<String> {
        if self.embedded.active_layer_id.as_deref() != Some(layer_id) {
            return Vec::new();
        }
        if !self.embedded.selected_node_ids.is_empty() {
            self.embedded.selected_node_ids.clone()
        } else if let Some(node_id) = &self.embedded.selected_node_id {
            vec![node_id.clone()]
        } else {
            Vec::new()
        }
    }

    /// Returns the hovered node/layer ID for the given embedded `3d-whaletwin*` wrapper layer.
    #[must_use]
    pub fn embedded_hover_for(&self, layer_id: &str) -> Option<String> {
        (self.embedded.active_layer_id.as_deref() == Some(layer_id))
            .then(|| self.embedded.hovered_node_id.clone())
            .flatten()
    }

    /// Returns runtime selected node IDs for standalone `SceneView::Scene`.
    #[must_use]
    pub fn scene_selection_ids(&self) -> Vec<String> {
        if !self.scene_selected_node_ids.is_empty() {
            self.scene_selected_node_ids.clone()
        } else {
            self.scene_selected_node_id.iter().cloned().collect()
        }
    }

    fn apply_v2_selection_rules(
        twin_doc: Option<&digitaltwin_scene::TwinSceneDocument>,
        selected_ids: &mut Vec<String>,
        primary_id: &mut Option<String>,
        node_id: &str,
    ) -> bool {
        let (allow_unhighlight, exclusive_ancestor_id) = twin_doc
            .and_then(|doc| {
                let by_id: HashMap<&str, &TwinSceneNode> = doc
                    .nodes
                    .iter()
                    .filter(|n| !n.id.is_empty())
                    .map(|n| (n.id.as_str(), n))
                    .collect();
                let node = by_id.get(node_id).copied()?;
                let allow_unhighlight = match node.extra_props.get("allow-unhighlight-on-pick") {
                    Some(TwinPropValue::Bool(b)) => *b,
                    _ => true,
                };
                // Check nearest map3d / group ancestor's `child-selection-exclusive` flag.
                // Default is `true` (exclusive). When `false` on every ancestor group, allow
                // multi-region runtime highlight!
                let mut cur = node
                    .parent_id
                    .as_deref()
                    .and_then(|p| by_id.get(p).copied());
                let mut found_non_exclusive_group = false;
                let mut exclusive_anc: Option<String> = None;
                for _ in 0..16 {
                    let Some(anc) = cur else {
                        break;
                    };
                    if let Some(TwinPropValue::Bool(excl)) =
                        anc.extra_props.get("child-selection-exclusive")
                    {
                        if *excl {
                            exclusive_anc = Some(anc.id.clone());
                            break;
                        }
                        found_non_exclusive_group = true;
                    }
                    cur = anc.parent_id.as_deref().and_then(|p| by_id.get(p).copied());
                }
                let excl_scope = if doc.scene_settings.child_selection_exclusive {
                    Some(String::new())
                } else if exclusive_anc.is_some() {
                    exclusive_anc
                } else if found_non_exclusive_group {
                    None
                } else {
                    Some(String::new())
                };
                Some((allow_unhighlight, excl_scope))
            })
            .unwrap_or((true, Some(String::new())));

        // Sync `selected_ids` if caller mutated `primary_id` directly.
        if selected_ids.is_empty()
            && let Some(prev) = primary_id.clone()
        {
            selected_ids.push(prev);
        }

        if let Some(pos) = selected_ids.iter().position(|id| id == node_id) {
            if allow_unhighlight {
                selected_ids.remove(pos);
                *primary_id = selected_ids.last().cloned();
                return false;
            }
            *primary_id = Some(node_id.to_owned());
            return true;
        }

        if let Some(excl_anc_id) = exclusive_ancestor_id {
            if excl_anc_id.is_empty() {
                selected_ids.clear();
            } else if let Some(doc) = twin_doc {
                let by_id: HashMap<&str, &TwinSceneNode> = doc
                    .nodes
                    .iter()
                    .filter(|n| !n.id.is_empty())
                    .map(|n| (n.id.as_str(), n))
                    .collect();
                selected_ids.retain(|existing_id| {
                    let mut cur = by_id.get(existing_id.as_str()).copied();
                    for _ in 0..16 {
                        let Some(c) = cur else {
                            return true;
                        };
                        if c.id == excl_anc_id {
                            return false;
                        }
                        cur = c.parent_id.as_deref().and_then(|p| by_id.get(p).copied());
                    }
                    true
                });
            }
        }
        selected_ids.push(node_id.to_owned());
        *primary_id = Some(node_id.to_owned());
        true
    }

    fn apply_runtime_v2_node_selection(&mut self, node_id: &str) -> bool {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_ref();
        Self::apply_v2_selection_rules(
            twin_doc,
            &mut self.scene_selected_node_ids,
            &mut self.scene_selected_node_id,
            node_id,
        )
    }

    fn apply_embedded_v2_node_selection(&mut self, layer_id: &str, node_id: &str) -> bool {
        if self.embedded.active_layer_id.as_deref() != Some(layer_id) {
            self.embedded.active_layer_id = Some(layer_id.to_owned());
            self.embedded.selected_node_ids.clear();
            self.embedded.selected_node_id = None;
        }
        let twin_doc = self
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .and_then(|l| l.twin_scene.as_ref())
            .and_then(|b| b.twin_scene_doc.as_ref());
        Self::apply_v2_selection_rules(
            twin_doc,
            &mut self.embedded.selected_node_ids,
            &mut self.embedded.selected_node_id,
            node_id,
        )
    }

    /// Returns runtime hovered node ID for standalone `SceneView::Scene`.
    #[must_use]
    pub fn scene_hover_id(&self) -> Option<String> {
        self.scene_hovered_node_id.clone()
    }

    /// Returns active `(selected_monomer_id, hovered_monomer_id)` for the active 3D view.
    #[must_use]
    pub fn active_monomer_selection_and_hover(&self) -> (Option<String>, Option<String>) {
        if self.doc.active_board.view == SceneView::Scene {
            (
                self.scene_selected_monomer_id.clone(),
                self.scene_hovered_monomer_id.clone(),
            )
        } else {
            (
                self.embedded.selected_monomer_id.clone(),
                self.embedded.hovered_monomer_id.clone(),
            )
        }
    }

    fn start_move_2d(&mut self, x: f32, y: f32, bw: f32, bh: f32, primary_fallback_id: String) {
        let mut move_ids = Vec::new();
        let mut seen = HashSet::new();
        for sel_id in &self.doc.selected_ids {
            if let Some(layer) = self
                .doc
                .active_board
                .layers
                .iter()
                .find(|l| &l.id == sel_id)
                && !layer.locked
                && !digitaltwin_scene::is_layer_effectively_hidden(
                    layer,
                    &self.doc.active_board.layers,
                )
                && seen.insert(layer.id.clone())
            {
                move_ids.push(layer.id.clone());
                // A board group moves its entire contents, even children that
                // are individually locked against direct editing.
                let move_locked_descendants =
                    layer.preset_id.as_deref() == Some("board-group-panel");
                for desc_id in collect_descendant_ids(&self.doc.active_board.layers, sel_id) {
                    if let Some(desc) = self
                        .doc
                        .active_board
                        .layers
                        .iter()
                        .find(|l| l.id == desc_id)
                        && (move_locked_descendants || !desc.locked)
                        && seen.insert(desc_id.clone())
                    {
                        move_ids.push(desc_id);
                    }
                }
            }
        }

        let items: Vec<(String, Rect2D, f32, f32)> = move_ids
            .iter()
            .filter_map(|id| {
                self.doc
                    .active_board
                    .layers
                    .iter()
                    .find(|l| &l.id == id)
                    .map(|l| {
                        (
                            l.id.clone(),
                            layer_rect_on_board(l, bw, bh),
                            l.center[1],
                            l.size[1],
                        )
                    })
            })
            .collect();

        let primary_id = self
            .doc
            .selected_ids
            .first()
            .cloned()
            .unwrap_or(primary_fallback_id);
        if !items.is_empty() {
            self.gesture = Some(Gesture::Move2D {
                start_pointer: [x, y],
                moved: false,
                locked_axis: None,
                primary_id,
                items,
            });
        }
    }

    fn hit_test_whaletwin_drag_bar(
        &self,
        x: f32,
        y: f32,
        transform: &ArtboardTransform,
    ) -> Option<String> {
        if self.doc.mode != RenderMode::Editor || self.doc.active_board.view != SceneView::Board {
            return None;
        }
        let bw = self.doc.active_board.settings.width_px;
        let bh = self.doc.active_board.settings.height_px;
        let matches_bar = |layer: &LayerNode| -> bool {
            if digitaltwin_scene::is_layer_effectively_hidden(layer, &self.doc.active_board.layers)
                || layer.locked
                || layer.widget_config.mouse_through
                || !layer.is_whaletwin()
            {
                return false;
            }
            let rect = layer_rect_on_board(layer, bw, bh);
            hit_test_whaletwin_drag_bar(
                rect,
                layer.style.rotation_deg,
                [x, y],
                *transform,
                self.viewport_size,
            )
        };

        for layer in self.doc.active_board.layers.iter().rev() {
            if self.doc.selected_ids.iter().any(|id| id == &layer.id) && matches_bar(layer) {
                return Some(layer.id.clone());
            }
        }
        if let Some(hovered_id) = self.overlay.hovered_id.as_deref()
            && let Some(layer) = self
                .doc
                .active_board
                .layers
                .iter()
                .find(|l| l.id == hovered_id)
            && matches_bar(layer)
        {
            return Some(layer.id.clone());
        }
        None
    }

    fn embedded_layer_viewport_hit(
        transform: ArtboardTransform,
        board: &BoardLayerStack,
        layer: &LayerNode,
    ) -> Option<(String, [f32; 4])> {
        if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
            || !layer.is_whaletwin()
            || layer.twin_scene.is_none()
            || !layer.widget_config.should_load
        {
            return None;
        }
        let rect = layer_rect_on_board(layer, board.settings.width_px, board.settings.height_px);
        let vp_rect = transform.board_rect_to_viewport(rect);
        Some((
            layer.id.clone(),
            [vp_rect.x, vp_rect.y, vp_rect.w, vp_rect.h],
        ))
    }

    fn editor_selected_embedded_at(&self, x: f32, y: f32) -> Option<(String, [f32; 4])> {
        if self.doc.mode != RenderMode::Editor
            || self.doc.active_board.view != SceneView::Board
            || self.doc.selected_ids.is_empty()
        {
            return None;
        }
        if x < 0.0 || y < 0.0 || x > self.viewport_size[0] || y > self.viewport_size[1] {
            return None;
        }
        let settings = &self.doc.active_board.settings;
        let transform = compute_artboard_viewport(
            self.viewport_size,
            [settings.width_px, settings.height_px],
            self.doc.mode,
            settings.display_mode,
            self.doc.zoom,
            self.doc.pan_offset,
        );
        let board_pt = transform.viewport_to_board_point(x, y);
        let boards = [Some(&self.doc.active_board), {
            if self.doc.active_role != ActiveRole::Back {
                self.doc.backboard.as_ref()
            } else {
                None
            }
        }];
        for board in boards.into_iter().flatten() {
            for layer in board.layers.iter().rev() {
                if !self.doc.selected_ids.iter().any(|id| id == &layer.id) {
                    continue;
                }
                let rect =
                    layer_rect_on_board(layer, board.settings.width_px, board.settings.height_px);
                let [lx, ly] = rotate_point_around(
                    board_pt[0],
                    board_pt[1],
                    rect.center_x(),
                    rect.center_y(),
                    -layer.style.rotation_deg.to_radians(),
                );
                if rect.contains(lx, ly)
                    && let Some(hit) = Self::embedded_layer_viewport_hit(transform, board, layer)
                {
                    return Some(hit);
                }
            }
        }
        None
    }

    fn editor_embedded_body_at(&self, x: f32, y: f32) -> Option<(String, [f32; 4])> {
        if self.doc.mode != RenderMode::Editor || self.doc.active_board.view != SceneView::Board {
            return None;
        }
        let settings = &self.doc.active_board.settings;
        let transform = compute_artboard_viewport(
            self.viewport_size,
            [settings.width_px, settings.height_px],
            self.doc.mode,
            settings.display_mode,
            self.doc.zoom,
            self.doc.pan_offset,
        );
        let board_pt = transform.viewport_to_board_point(x, y);
        if let Some(hit_idx) = hit_test_editor_2d_layers(
            &self.doc.active_board.layers,
            board_pt,
            settings.width_px,
            settings.height_px,
        ) {
            let layer = &self.doc.active_board.layers[hit_idx];
            return Self::embedded_layer_viewport_hit(transform, &self.doc.active_board, layer);
        }
        if self.doc.active_role != ActiveRole::Back
            && let Some(backboard) = &self.doc.backboard
            && let Some(hit_idx) = hit_test_editor_2d_layers(
                &backboard.layers,
                board_pt,
                backboard.settings.width_px,
                backboard.settings.height_px,
            )
        {
            let layer = &backboard.layers[hit_idx];
            return Self::embedded_layer_viewport_hit(transform, backboard, layer);
        }
        None
    }

    fn editor_embedded_at(&self, x: f32, y: f32) -> Option<(String, [f32; 4])> {
        if self.doc.active_board.view == SceneView::Scene {
            return None;
        }
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(
                self.viewport_size[0].max(1.0),
                self.viewport_size[1].max(1.0),
            ),
        );
        let (layer, _, sub_rect) = find_embedded_twin(&self.doc, vp_rect, self.last_transform)?;
        if layer.hidden
            || layer.widget_config.mouse_through
            || !layer.widget_config.should_load
            || !sub_rect.contains(pos2(x, y))
        {
            return None;
        }
        Some((
            layer.id.clone(),
            [
                sub_rect.left(),
                sub_rect.top(),
                sub_rect.width(),
                sub_rect.height(),
            ],
        ))
    }

    pub(crate) fn find_paired_twin_node(&self, layer_or_node_id: &str) -> Option<&TwinSceneNode> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_ref()?;
        twin_doc.nodes.iter().find(|n| {
            n.id == layer_or_node_id
                || matches!(
                    n.extra_props.get("sourceLayerId"),
                    Some(TwinPropValue::Str(sid)) if sid == layer_or_node_id
                )
        })
    }

    fn resolve_gizmo_target_snapshot(&self, target_id: &str) -> Option<GizmoTargetSnapshot> {
        if let Some(layer) = self
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == target_id)
        {
            let paired = self.find_paired_twin_node(target_id);
            let rot_xyz = paired.map_or(
                [
                    layer.style.rotate_x_deg,
                    layer.style.rotation_deg,
                    layer.style.rotate_y_deg,
                ],
                |n| n.rotation_deg,
            );
            let node_scale = paired.map_or([1.0, 1.0, 1.0], |n| n.scale);
            return Some(GizmoTargetSnapshot {
                center: layer.center,
                node_world_pos: layer.center,
                size: layer.size,
                rot_xyz,
                node_scale,
                has_paired_node: paired.is_some(),
                parent_mirrored: false,
            });
        }
        if let Some(node) = self.find_paired_twin_node(target_id) {
            let node_world_pos = self.v2_node_world_position(node);
            let gizmo_origin = self.v2_node_gizmo_origin(node);
            let parent_mirrored =
                self.doc
                    .active_board
                    .twin_scene_doc
                    .as_ref()
                    .is_some_and(|doc| {
                        Self::v2_node_parent_world_mat4(doc, node.parent_id.as_deref())
                            .determinant()
                            < 0.0
                    });
            return Some(GizmoTargetSnapshot {
                center: gizmo_origin,
                node_world_pos,
                size: Self::v2_node_aabb_size(node),
                rot_xyz: node.rotation_deg,
                node_scale: node.scale,
                has_paired_node: true,
                parent_mirrored,
            });
        }
        let cam = self.find_transformable_camera(target_id)?;
        Some(GizmoTargetSnapshot {
            center: cam.pose.position,
            node_world_pos: cam.pose.position,
            size: [1.0, 1.0, 1.0],
            rot_xyz: Self::camera_euler_deg(cam),
            node_scale: [1.0, 1.0, 1.0],
            has_paired_node: true,
            parent_mirrored: false,
        })
    }

    fn resolve_gizmo_start_bounds(
        &self,
        target_id: &str,
        start_center: [f32; 3],
        start_size: [f32; 3],
    ) -> ([f32; 3], [f32; 3]) {
        if let Some(twin_doc) = self.doc.active_board.twin_scene_doc.as_ref()
            && let Some((bmin, bmax)) = self.resolve_node_subtree_world_bounds(twin_doc, target_id)
        {
            return (bmin.to_array(), bmax.to_array());
        }
        if let Some(b) = self.node_world_bounds.get(target_id)
            && b.center.into_iter().chain(b.size).all(f32::is_finite)
        {
            let c = Vec3::from_array(b.center);
            let h = Vec3::from_array(b.size).abs() * 0.5;
            return ((c - h).to_array(), (c + h).to_array());
        }
        let c = Vec3::from_array(start_center);
        let h = Vec3::from_array(start_size).abs() * 0.5;
        ((c - h).to_array(), (c + h).to_array())
    }

    fn collect_gizmo_snap_neighbors(&self, dragged_id: &str) -> Vec<(Vec3, Vec3)> {
        let mut out = Vec::new();
        let twin_doc_opt = self.doc.active_board.twin_scene_doc.as_ref();
        let mut excluded: HashSet<&str> = HashSet::new();
        excluded.insert(dragged_id);
        if let Some(dn) = self.find_paired_twin_node(dragged_id) {
            excluded.insert(dn.id.as_str());
            if let Some(TwinPropValue::Str(sid)) = dn.extra_props.get("sourceLayerId") {
                excluded.insert(sid.as_str());
            }
            if let Some(twin_doc) = twin_doc_opt {
                let mut stack = vec![dn.id.as_str()];
                while let Some(cur) = stack.pop() {
                    for candidate in &twin_doc.nodes {
                        if candidate.parent_id.as_deref() == Some(cur)
                            && excluded.insert(candidate.id.as_str())
                        {
                            stack.push(candidate.id.as_str());
                        }
                    }
                }
            }
        }
        let paired_layer_ids: HashSet<&str> = twin_doc_opt
            .map(|doc| {
                doc.nodes
                    .iter()
                    .filter_map(|n| match n.extra_props.get("sourceLayerId") {
                        Some(TwinPropValue::Str(sid)) if !sid.is_empty() => Some(sid.as_str()),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();

        for layer in &self.doc.active_board.layers {
            if layer.hidden
                || excluded.contains(layer.id.as_str())
                || paired_layer_ids.contains(layer.id.as_str())
            {
                continue;
            }
            let preset = layer.preset_id.as_deref().unwrap_or("");
            let is_ground = preset == "3d-ground"
                || (layer.size[1] <= 0.6
                    && layer.center[1] <= 0.15
                    && layer.size[0] >= 4.0
                    && layer.size[2] >= 4.0);
            if is_ground {
                continue;
            }
            let (bmin, bmax) = if let Some(b) = self.node_world_bounds.get(&layer.id)
                && b.center.into_iter().chain(b.size).all(f32::is_finite)
            {
                let c = Vec3::from_array(b.center);
                let h = Vec3::from_array(b.size).abs() * 0.5;
                (c - h, c + h)
            } else {
                let c = Vec3::from_array(layer.center);
                let h = Vec3::from_array(layer.size).abs() * 0.5;
                (c - h, c + h)
            };
            out.push((bmin, bmax));
        }

        if let Some(twin_doc) = twin_doc_opt {
            let mut parents_with_children: HashSet<&str> = HashSet::new();
            for n in &twin_doc.nodes {
                if let Some(pid) = n
                    .parent_id
                    .as_deref()
                    .filter(|p| !p.is_empty() && *p != n.id)
                {
                    parents_with_children.insert(pid);
                }
            }
            for n in &twin_doc.nodes {
                if !n.visible
                    || n.id.is_empty()
                    || excluded.contains(n.id.as_str())
                    || n.id.starts_with("__")
                    || n.extra_props.contains_key("folderRole")
                    || matches!(
                        n.id.as_str(),
                        "group-models"
                            | "group-shapes"
                            | "group-plotting"
                            | "group-gis"
                            | "group-surfaces"
                            | "group-fx"
                            | "group-animations"
                            | "group-panorama"
                    )
                    || matches!(
                        n.extra_props.get("kitPieceType"),
                        Some(TwinPropValue::Str(s))
                            if matches!(s.as_str(), "model-manager-v2" | "piece-group")
                    )
                    || (n.kind == TwinNodeKind::TransformGroup
                        && parents_with_children.contains(n.id.as_str()))
                    || !matches!(
                        n.kind,
                        TwinNodeKind::GltfModel
                            | TwinNodeKind::Primitive
                            | TwinNodeKind::TransformGroup
                    )
                    || (matches!(
                        &n.payload,
                        Some(TwinNodePayload::Primitive {
                            shape: TwinPrimitiveShape::Plane,
                            ..
                        })
                    ) && n.position[1] <= 0.5)
                    || n.extra_props.contains_key("mapMeshPart")
                    || n.extra_props.contains_key("mapVizPart")
                {
                    continue;
                }
                let (bmin, bmax) = if let Some(b) = self.node_world_bounds.get(&n.id)
                    && b.center.into_iter().chain(b.size).all(f32::is_finite)
                {
                    let c = Vec3::from_array(b.center);
                    let h = Vec3::from_array(b.size).abs() * 0.5;
                    (c - h, c + h)
                } else if let Some(bounds) = self.resolve_node_subtree_world_bounds(twin_doc, &n.id)
                {
                    bounds
                } else {
                    let c = Vec3::from_array(self.v2_node_world_position(n));
                    let h = Vec3::from_array(Self::v2_node_aabb_size(n)).abs() * 0.5;
                    (c - h, c + h)
                };
                out.push((bmin, bmax));
            }
        }
        out
    }

    fn configured_translate_grid_step(&self) -> Option<f32> {
        self.active_twin_settings()
            .map(|doc| &doc.scene_settings.grid)
            .filter(|grid| grid.enabled && grid.step.is_finite() && grid.step > 0.0)
            .map(|grid| grid.step)
    }

    fn translate_grid_step(&self) -> f32 {
        self.configured_translate_grid_step()
            .unwrap_or(TRANSLATE_SNAP_STEP)
    }

    fn compute_3d_translate_snap(
        &self,
        dragged_id: &str,
        start_c: Vec3,
        start_bounds: ([f32; 3], [f32; 3]),
        raw_delta: Vec3,
        enabled_axes: [bool; 3],
    ) -> (Vec3, Vec<Gizmo3DSnapGuide>) {
        let cam_dist = Vec3::from_array(self.doc.active_board.camera.position)
            .distance(Vec3::from_array(self.doc.active_board.camera.target))
            .max(1.0);
        let thresh = (cam_dist * 0.018).clamp(0.08, 0.75);
        let drag_min = Vec3::from_array(start_bounds.0) + raw_delta;
        let drag_max = Vec3::from_array(start_bounds.1) + raw_delta;
        let drag_c = (drag_min + drag_max) * 0.5;
        let drag_h = (drag_max - drag_min).abs() * 0.5;
        let neighbors = self.collect_gizmo_snap_neighbors(dragged_id);

        let mut final_delta = raw_delta;
        let mut guides = Vec::new();

        for ax in 0..3_usize {
            if !enabled_axes[ax] {
                continue;
            }
            // Candidate tuple: (abs_dist, priority 0=ground 1=contact 2=center 3=edge, corr, guide)
            let mut best: Option<(f32, u8, f32, Gizmo3DSnapGuide)> = None;
            let consider = |best: &mut Option<(f32, u8, f32, Gizmo3DSnapGuide)>,
                            dist: f32,
                            prio: u8,
                            corr: f32,
                            guide: Gizmo3DSnapGuide| {
                if dist > thresh {
                    return;
                }
                let replace = match best {
                    None => true,
                    Some((b_dist, b_prio, _, _)) => {
                        dist + 0.02 < *b_dist || ((dist - *b_dist).abs() <= 0.02 && prio < *b_prio)
                    }
                };
                if replace {
                    *best = Some((dist, prio, corr, guide));
                }
            };

            if ax == 1 {
                let dist = drag_min.y.abs();
                let ext = drag_h.x.max(drag_h.z).clamp(0.75, 5.0);
                consider(
                    &mut best,
                    dist,
                    0,
                    -drag_min.y,
                    Gizmo3DSnapGuide {
                        start_world: [drag_c.x - ext, 0.0, drag_c.z],
                        end_world: [drag_c.x + ext, 0.0, drag_c.z],
                        axis: 1,
                        is_ground: true,
                        label: "贴地".to_owned(),
                    },
                );
            }

            let o1 = (ax + 1) % 3;
            let o2 = (ax + 2) % 3;
            for &(nb_min, nb_max) in &neighbors {
                let nb_c = (nb_min + nb_max) * 0.5;
                let nb_h = (nb_max - nb_min).abs() * 0.5;
                let cross_dist = ((drag_c[o1] - nb_c[o1]).abs() - (drag_h[o1] + nb_h[o1]))
                    .max(0.0)
                    .hypot(((drag_c[o2] - nb_c[o2]).abs() - (drag_h[o2] + nb_h[o2])).max(0.0));
                if cross_dist > (drag_h.length() + nb_h.length()) * 4.0 + 30.0 {
                    continue;
                }

                // 1. Center alignment.
                let center_corr = nb_c[ax] - drag_c[ax];
                let mut c_snap = drag_c;
                c_snap[ax] = nb_c[ax];
                consider(
                    &mut best,
                    center_corr.abs(),
                    2,
                    center_corr,
                    Gizmo3DSnapGuide {
                        start_world: c_snap.to_array(),
                        end_world: nb_c.to_array(),
                        axis: ax as u8,
                        is_ground: false,
                        label: "中心对齐".to_owned(),
                    },
                );

                // 2. Edge/face alignments (flush contact + top stacking + edge flush).
                let make_edge_guide =
                    |plane_val: f32, prio: u8, label: &str| -> (u8, Gizmo3DSnapGuide) {
                        let y_anchor = if ax == 1 {
                            plane_val
                        } else {
                            drag_min.y.min(nb_min.y).max(0.0)
                        };
                        let mut p0 = if ax == 1 {
                            Vec3::new(drag_c.x, plane_val, drag_c.z)
                        } else {
                            Vec3::new(drag_c.x, y_anchor, drag_c.z)
                        };
                        let mut p1 = if ax == 1 {
                            Vec3::new(nb_c.x, plane_val, nb_c.z)
                        } else {
                            Vec3::new(nb_c.x, y_anchor, nb_c.z)
                        };
                        p0[ax] = plane_val;
                        p1[ax] = plane_val;
                        if p0.distance(p1) < 0.05 {
                            p0[o2] -= 0.6;
                            p1[o2] += 0.6;
                        }
                        (
                            prio,
                            Gizmo3DSnapGuide {
                                start_world: p0.to_array(),
                                end_world: p1.to_array(),
                                axis: ax as u8,
                                is_ground: false,
                                label: label.to_owned(),
                            },
                        )
                    };

                for (corr, plane_val, prio, label) in [
                    (nb_max[ax] - drag_min[ax], nb_max[ax], 1, "贴合"),
                    (nb_min[ax] - drag_max[ax], nb_min[ax], 1, "贴合"),
                    (nb_min[ax] - drag_min[ax], nb_min[ax], 3, "边缘对齐"),
                    (nb_max[ax] - drag_max[ax], nb_max[ax], 3, "边缘对齐"),
                ] {
                    let (g_prio, guide) = make_edge_guide(plane_val, prio, label);
                    consider(&mut best, corr.abs(), g_prio, corr, guide);
                }
            }

            if let Some((_, _, corr, guide)) = best {
                final_delta[ax] = raw_delta[ax] + corr;
                guides.push(guide);
            } else if let Some(step) = self.configured_translate_grid_step() {
                final_delta[ax] = snap_step(start_c[ax] + raw_delta[ax], step, true) - start_c[ax];
            } else {
                final_delta[ax] = snap_step(raw_delta[ax], TRANSLATE_SNAP_STEP, true);
            }
        }

        (start_c + final_delta, guides)
    }

    pub(crate) fn node_local_mat4(node: &TwinSceneNode) -> Mat4 {
        let t = Vec3::new(
            if node.position[0].is_finite() {
                node.position[0]
            } else {
                0.0
            },
            if node.position[1].is_finite() {
                node.position[1]
            } else {
                0.0
            },
            if node.position[2].is_finite() {
                node.position[2]
            } else {
                0.0
            },
        );
        let rot_raw = Quat::from_euler(
            EulerRot::YXZ,
            node.rotation_deg[1].to_radians(),
            node.rotation_deg[0].to_radians(),
            node.rotation_deg[2].to_radians(),
        );
        let r = if rot_raw.is_finite() {
            rot_raw
        } else {
            Quat::IDENTITY
        };
        let safe_axis = |v: f32| -> f32 {
            if !v.is_finite() {
                1.0
            } else if v.abs() < 1e-4 {
                if v.is_sign_negative() { -1e-4 } else { 1e-4 }
            } else {
                v
            }
        };
        let s = Vec3::new(
            safe_axis(node.scale[0]),
            safe_axis(node.scale[1]),
            safe_axis(node.scale[2]),
        );
        Mat4::from_scale_rotation_translation(s, r, t)
    }

    pub(crate) fn v2_node_parent_world_mat4(
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        parent_id: Option<&str>,
    ) -> Mat4 {
        let mut chain: Vec<&TwinSceneNode> = Vec::new();
        let mut cur = parent_id;
        let mut hops = 0_usize;
        while let Some(pid) = cur {
            if hops >= 16 {
                break;
            }
            hops += 1;
            let Some(pnode) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
                break;
            };
            chain.push(pnode);
            cur = pnode.parent_id.as_deref().filter(|next| *next != pnode.id);
        }
        let mut acc = Mat4::IDENTITY;
        for anc in chain.into_iter().rev() {
            let mut local = Self::node_local_mat4(anc);
            if anc
                .independent_origin
                .as_ref()
                .is_some_and(|origin| origin.enabled)
            {
                let enu = crate::postfx::resolve_node_enu_position(
                    anc,
                    &twin_doc.scene_settings.world_origin,
                );
                if enu.is_finite() {
                    local.w_axis = enu.extend(1.0);
                }
                acc = local;
            } else {
                acc *= local;
            }
        }
        acc
    }

    pub(crate) fn v2_node_world_mat4(
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        node: &TwinSceneNode,
    ) -> Mat4 {
        if node
            .independent_origin
            .as_ref()
            .is_some_and(|origin| origin.enabled)
        {
            let mut local = Self::node_local_mat4(node);
            let enu = crate::postfx::resolve_node_enu_position(
                node,
                &twin_doc.scene_settings.world_origin,
            );
            if enu.is_finite() {
                local.w_axis = enu.extend(1.0);
            }
            return local;
        }
        Self::v2_node_parent_world_mat4(twin_doc, node.parent_id.as_deref())
            * Self::node_local_mat4(node)
    }

    fn v2_node_world_position(&self, node: &TwinSceneNode) -> [f32; 3] {
        let Some(twin_doc) = self.doc.active_board.twin_scene_doc.as_ref() else {
            return node.position;
        };
        let parent_mat = Self::v2_node_parent_world_mat4(twin_doc, node.parent_id.as_deref());
        let local_pos = Vec3::new(
            if node.position[0].is_finite() {
                node.position[0]
            } else {
                0.0
            },
            if node.position[1].is_finite() {
                node.position[1]
            } else {
                0.0
            },
            if node.position[2].is_finite() {
                node.position[2]
            } else {
                0.0
            },
        );
        let world = parent_mat.transform_point3(local_pos);
        if world.is_finite() {
            world.to_array()
        } else {
            node.position
        }
    }

    /// Computes the world-space gizmo origin for `node`: for 3D map regions & sub-meshes,
    /// places the gizmo directly on top of the selected district's center (matching Shanhaibi);
    /// for regular v2 nodes, returns `v2_node_world_position`.
    fn v2_node_gizmo_origin(&self, node: &TwinSceneNode) -> [f32; 3] {
        if let Some(twin_doc) = self.doc.active_board.twin_scene_doc.as_ref()
            && Self::is_node_within_map3d(twin_doc, node)
            && let Some((bmin, bmax)) = self.resolve_node_subtree_world_bounds(twin_doc, &node.id)
        {
            return [
                (bmin.x + bmax.x) * 0.5,
                bmax.y.max((bmin.y + bmax.y) * 0.5),
                (bmin.z + bmax.z) * 0.5,
            ];
        }
        self.v2_node_world_position(node)
    }

    fn sync_paired_twin_node_position(
        &mut self,
        layer_or_node_id: &str,
        next_world_pos: [f32; 3],
    ) -> Option<([f32; 3], [f32; 3])> {
        let local_pos = {
            let twin_doc = self.doc.active_board.twin_scene_doc.as_ref()?;
            let node = twin_doc.nodes.iter().find(|n| {
                n.id == layer_or_node_id
                    || matches!(
                        n.extra_props.get("sourceLayerId"),
                        Some(TwinPropValue::Str(sid)) if sid == layer_or_node_id
                    )
            })?;
            let parent_mat = Self::v2_node_parent_world_mat4(twin_doc, node.parent_id.as_deref());
            let inv = parent_mat.inverse();
            let lp = inv.transform_point3(Vec3::from_array(next_world_pos));
            if lp.is_finite() {
                lp.to_array()
            } else {
                next_world_pos
            }
        };
        let twin_doc = self.doc.active_board.twin_scene_doc.as_mut()?;
        let node = twin_doc.nodes.iter_mut().find(|n| {
            n.id == layer_or_node_id
                || matches!(
                    n.extra_props.get("sourceLayerId"),
                    Some(TwinPropValue::Str(sid)) if sid == layer_or_node_id
                )
        })?;
        let old_local = Vec3::from_array(node.position);
        node.position = local_pos;
        let is_ao_region = matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        );
        let ao_mat_id = if is_ao_region {
            node.extra_props.insert(
                "center".to_owned(),
                TwinPropValue::FloatList(vec![
                    f64::from(local_pos[0]),
                    f64::from(local_pos[1]),
                    f64::from(local_pos[2]),
                ]),
            );
            node.material_id
                .clone()
                .or_else(|| match node.extra_props.get("aoMaterialId") {
                    Some(TwinPropValue::Str(mid)) if !mid.is_empty() => Some(mid.clone()),
                    _ => None,
                })
        } else {
            None
        };
        let node_id = node.id.clone();
        let size = Self::v2_node_aabb_size(node);
        let parent_id_opt = node.parent_id.clone();
        if let Some(mid) = ao_mat_id
            && let Some(mat) = twin_doc.materials.iter_mut().find(|m| m.id == mid)
            && let Some(ao) = mat.ao_region.as_mut()
        {
            ao.center = local_pos;
        }
        let parent_mat = Self::v2_node_parent_world_mat4(twin_doc, parent_id_opt.as_deref());
        let world_delta = parent_mat.transform_point3(Vec3::from_array(local_pos))
            - parent_mat.transform_point3(old_local);
        // Shift cached world bounds for this node and its descendants so the gizmo tracks smoothly in real time.
        let mut subtree_ids: Vec<String> = vec![node_id.clone()];
        let mut cursor = 0_usize;
        while cursor < subtree_ids.len() {
            let cur_id = subtree_ids[cursor].clone();
            cursor += 1;
            for child in &twin_doc.nodes {
                if child.parent_id.as_deref() == Some(cur_id.as_str())
                    && !subtree_ids.iter().any(|existing| existing == &child.id)
                {
                    subtree_ids.push(child.id.clone());
                }
            }
        }
        if world_delta.is_finite() {
            for sid in subtree_ids {
                if let Some(bounds) = self.node_world_bounds.get_mut(&sid) {
                    bounds.center[0] += world_delta.x;
                    bounds.center[1] += world_delta.y;
                    bounds.center[2] += world_delta.z;
                }
            }
        }
        Some((local_pos, size))
    }

    fn sync_paired_twin_node_rotation(
        &mut self,
        layer_or_node_id: &str,
        next_rot_xyz: [f32; 3],
    ) -> Option<([f32; 3], [f32; 3])> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_mut()?;
        let node = twin_doc.nodes.iter_mut().find(|n| {
            n.id == layer_or_node_id
                || matches!(
                    n.extra_props.get("sourceLayerId"),
                    Some(TwinPropValue::Str(sid)) if sid == layer_or_node_id
                )
        })?;
        node.rotation_deg = next_rot_xyz;
        Some((node.position, Self::v2_node_aabb_size(node)))
    }

    fn sync_twin_camera_position(
        &mut self,
        cam_id: &str,
        next_pos: [f32; 3],
    ) -> Option<([f32; 3], [f32; 3])> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_mut()?;
        let cam = twin_doc.cameras.iter_mut().find(|c| {
            c.id == cam_id && matches!(c.kind, TwinCameraKind::Walk | TwinCameraKind::Fps)
        })?;
        let old_pos = Vec3::from_array(cam.pose.position);
        let old_tgt = Vec3::from_array(cam.pose.target);
        let delta = Vec3::from_array(next_pos) - old_pos;
        cam.pose.position = next_pos;
        cam.pose.target = (old_tgt + delta).to_array();
        Some((cam.pose.position, [1.0, 1.0, 1.0]))
    }

    fn sync_twin_camera_rotation(
        &mut self,
        cam_id: &str,
        next_rot_xyz: [f32; 3],
    ) -> Option<([f32; 3], [f32; 3])> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_mut()?;
        let cam = twin_doc.cameras.iter_mut().find(|c| {
            c.id == cam_id && matches!(c.kind, TwinCameraKind::Walk | TwinCameraKind::Fps)
        })?;
        let pos = Vec3::from_array(cam.pose.position);
        let focus_dist = (Vec3::from_array(cam.pose.target) - pos).length().max(1.0);
        let q = Quat::from_euler(
            EulerRot::YXZ,
            next_rot_xyz[1].to_radians(),
            next_rot_xyz[0].to_radians(),
            next_rot_xyz[2].to_radians(),
        );
        let fwd = (q * Vec3::NEG_Z).normalize_or(Vec3::NEG_Z);
        cam.rotation_deg = next_rot_xyz;
        cam.pose.target = (pos + fwd * focus_dist).to_array();
        Some((cam.pose.position, [1.0, 1.0, 1.0]))
    }

    fn sync_paired_twin_node_pose(
        &mut self,
        layer_or_node_id: &str,
        next_pos: [f32; 3],
        next_rot_xyz: [f32; 3],
    ) {
        let _ = self.sync_paired_twin_node_position(layer_or_node_id, next_pos);
        let _ = self.sync_paired_twin_node_rotation(layer_or_node_id, next_rot_xyz);
    }

    fn sync_paired_twin_node_size(
        &mut self,
        layer_or_node_id: &str,
        start_size: [f32; 3],
        next_size: [f32; 3],
        start_node_scale: [f32; 3],
    ) -> Option<[f32; 3]> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_mut()?;
        let node = twin_doc.nodes.iter_mut().find(|n| {
            n.id == layer_or_node_id
                || matches!(
                    n.extra_props.get("sourceLayerId"),
                    Some(TwinPropValue::Str(sid)) if sid == layer_or_node_id
                )
        })?;
        match &mut node.payload {
            Some(TwinNodePayload::Primitive {
                shape:
                    TwinPrimitiveShape::Sphere | TwinPrimitiveShape::Cylinder | TwinPrimitiveShape::Cone,
                radius,
                height,
                ..
            }) => {
                *radius = (next_size[0].max(next_size[2]) * 0.5).max(0.05);
                *height = next_size[1].max(0.05);
            }
            Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::PolygonPlane,
                ..
            }) => {
                let rx = next_size[0] / start_size[0].max(1e-4);
                let ry = next_size[1] / start_size[1].max(1e-4);
                let rz = next_size[2] / start_size[2].max(1e-4);
                let scale_axis = |base: f32, ratio: f32| -> f32 {
                    let sign = if base < 0.0 { -1.0 } else { 1.0 };
                    sign * (base.abs().max(0.01) * ratio).clamp(0.01, 10_000.0)
                };
                node.scale = [
                    scale_axis(start_node_scale[0], rx),
                    scale_axis(start_node_scale[1], ry),
                    scale_axis(start_node_scale[2], rz),
                ];
            }
            Some(TwinNodePayload::Primitive {
                width,
                height,
                depth,
                ..
            }) => {
                *width = next_size[0].max(0.01);
                *height = next_size[1].max(0.01);
                *depth = next_size[2].max(0.01);
                if matches!(
                    node.extra_props.get("shape"),
                    Some(TwinPropValue::Str(s)) if s == "ground"
                ) {
                    node.extra_props.insert(
                        "ground-size".to_owned(),
                        TwinPropValue::Str(format!("{},{}", *width, *depth)),
                    );
                }
            }
            _ => {
                if matches!(
                    node.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
                ) {
                    let clamped_ao = [
                        next_size[0].max(0.1),
                        next_size[1].max(0.1),
                        next_size[2].max(0.1),
                    ];
                    node.scale = [1.0, 1.0, 1.0];
                    node.extra_props.insert(
                        "size".to_owned(),
                        TwinPropValue::FloatList(vec![
                            f64::from(clamped_ao[0]),
                            f64::from(clamped_ao[1]),
                            f64::from(clamped_ao[2]),
                        ]),
                    );
                } else {
                    let rx = next_size[0] / start_size[0].max(1e-4);
                    let ry = next_size[1] / start_size[1].max(1e-4);
                    let rz = next_size[2] / start_size[2].max(1e-4);
                    let scale_axis = |base: f32, ratio: f32| -> f32 {
                        let sign = if base < 0.0 { -1.0 } else { 1.0 };
                        sign * (base.abs().max(0.01) * ratio).clamp(0.01, 10_000.0)
                    };
                    node.scale = [
                        scale_axis(start_node_scale[0], rx),
                        scale_axis(start_node_scale[1], ry),
                        scale_axis(start_node_scale[2], rz),
                    ];
                }
            }
        }
        let node_id = node.id.clone();
        let pos = node.position;
        let ao_mat_sync = if matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        ) {
            node.material_id
                .clone()
                .or_else(|| match node.extra_props.get("aoMaterialId") {
                    Some(TwinPropValue::Str(mid)) if !mid.is_empty() => Some(mid.clone()),
                    _ => None,
                })
                .map(|mid| {
                    (
                        mid,
                        [
                            next_size[0].max(0.1),
                            next_size[1].max(0.1),
                            next_size[2].max(0.1),
                        ],
                    )
                })
        } else {
            None
        };
        if let Some((mid, ao_sz)) = ao_mat_sync
            && let Some(mat) = twin_doc.materials.iter_mut().find(|m| m.id == mid)
            && let Some(ao) = mat.ao_region.as_mut()
        {
            ao.size = ao_sz;
        }
        if let Some(bounds) = self.node_world_bounds.get_mut(&node_id) {
            bounds.size = next_size;
        }
        Some(pos)
    }

    fn interactive_embedded_at(&self, x: f32, y: f32) -> Option<(String, [f32; 4])> {
        if !self.is_runtime_board() {
            return None;
        }
        let vp_rect = Rect::from_min_size(
            Pos2::ZERO,
            vec2(
                self.viewport_size[0].max(1.0),
                self.viewport_size[1].max(1.0),
            ),
        );
        let (layer, _, sub_rect) = find_embedded_twin(&self.doc, vp_rect, self.last_transform)?;
        if layer.widget_config.mouse_through || !sub_rect.contains(pos2(x, y)) {
            return None;
        }
        if self.runtime_layer_at(x, y) != Some(layer.id.as_str()) {
            return None;
        }
        Some((
            layer.id.clone(),
            [
                sub_rect.left(),
                sub_rect.top(),
                sub_rect.width(),
                sub_rect.height(),
            ],
        ))
    }

    fn find_embedded_board(&self, layer_id: &str) -> Option<&BoardLayerStack> {
        Self::find_embedded_board_in_doc(&self.doc, layer_id)
    }

    fn find_embedded_board_in_doc<'a>(
        doc: &'a CanvasDocument,
        layer_id: &str,
    ) -> Option<&'a BoardLayerStack> {
        doc.active_board
            .layers
            .iter()
            .find(|l| l.id == layer_id)
            .and_then(|l| l.twin_scene.as_deref())
            .or_else(|| {
                doc.backboard.as_ref().and_then(|b| {
                    b.layers
                        .iter()
                        .find(|l| l.id == layer_id)
                        .and_then(|l| l.twin_scene.as_deref())
                })
            })
    }

    fn find_embedded_board_mut(&mut self, layer_id: &str) -> Option<&mut BoardLayerStack> {
        if let Some(layer) = self
            .doc
            .active_board
            .layers
            .iter_mut()
            .find(|l| l.id == layer_id)
        {
            return layer.twin_scene.as_deref_mut();
        }
        self.doc.backboard.as_mut().and_then(|b| {
            b.layers
                .iter_mut()
                .find(|l| l.id == layer_id)
                .and_then(|l| l.twin_scene.as_deref_mut())
        })
    }

    fn v2_node_aabb_size(node: &TwinSceneNode) -> [f32; 3] {
        let sx = node.scale[0].abs().max(0.01);
        let sy = node.scale[1].abs().max(0.01);
        let sz = node.scale[2].abs().max(0.01);
        if matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        ) {
            let base = match node.extra_props.get("size") {
                Some(TwinPropValue::Vec3(v)) => *v,
                Some(TwinPropValue::FloatList(v)) if v.len() >= 3 => {
                    [v[0] as f32, v[1] as f32, v[2] as f32]
                }
                _ => [100.0, 100.0, 100.0],
            };
            return [
                (base[0].abs() * sx).max(0.1),
                (base[1].abs() * sy).max(0.1),
                (base[2].abs() * sz).max(0.1),
            ];
        }
        match &node.payload {
            Some(TwinNodePayload::Primitive {
                shape:
                    TwinPrimitiveShape::Sphere | TwinPrimitiveShape::Cylinder | TwinPrimitiveShape::Cone,
                radius,
                height,
                ..
            }) => {
                let d = (radius * 2.0).max(0.3);
                [
                    d * sx.max(0.2),
                    height.max(d) * sy.max(0.2),
                    d * sz.max(0.2),
                ]
            }
            Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::PolygonPlane,
                ..
            }) => [sx, sy, sz],
            Some(TwinNodePayload::Primitive {
                width,
                height,
                depth,
                ..
            }) => [
                (width * sx.max(0.2)).max(0.2),
                (height * sy.max(0.2)).max(0.2),
                (depth * sz.max(0.2)).max(0.2),
            ],
            _ => [sx, sy, sz],
        }
    }

    /// Synchronizes resolved world-space AABBs from [`crate::NodeVisualRegistry`] without bumping `scene_revision`.
    pub fn sync_node_world_bounds(&mut self, bounds: HashMap<String, NodeWorldBounds>) {
        self.node_world_bounds = bounds;
    }

    /// Synchronizes live [`TerrainHeightfieldCollider`] snapshots when `revision` advances.
    pub fn sync_terrain_colliders(
        &mut self,
        revision: u64,
        colliders: Vec<TerrainHeightfieldCollider>,
    ) {
        if self.terrain_collider_revision == revision && !colliders.is_empty() {
            return;
        }
        self.terrain_collider_revision = revision;
        self.terrain_colliders = colliders;
    }

    /// Ray-picks the nearest active terrain surface point in world coordinates under viewport
    /// CSS pixels `(x, y)` using exact 2D DDA + Möller-Trumbore triangle intersection.
    #[must_use]
    pub fn pick_3d_terrain_point(&self, x: f32, y: f32, include_holes: bool) -> Option<[f32; 3]> {
        if self.terrain_colliders.is_empty() {
            return None;
        }
        let (ray_origin, ray_dir) = self.viewport_ray(x, y)?;
        let mut best: Option<([f32; 3], f32)> = None;
        for collider in &self.terrain_colliders {
            if let Some((hit, dist)) = collider.raycast(ray_origin, ray_dir, include_holes)
                && best.as_ref().is_none_or(|(_, best_d)| dist < *best_d)
            {
                best = Some((hit, dist));
            }
        }
        best.map(|(hit, _)| hit)
    }

    /// Batch-samples world Y elevation across active terrain colliders for flattened `[x0, z0, x1, z1, ...]`
    /// coordinate pairs, returning `f32::NAN` where a point lies outside every terrain.
    #[must_use]
    pub fn sample_3d_terrain_heights(&self, xz_pairs: &[f32], include_holes: bool) -> Vec<f32> {
        let count = xz_pairs.len() / 2;
        let mut out = Vec::with_capacity(count);
        for pair in xz_pairs.as_chunks::<2>().0 {
            let wx = pair[0];
            let wz = pair[1];
            let mut best_y: Option<f32> = None;
            for collider in &self.terrain_colliders {
                if let Some(wy) = collider.sample_world_height(wx, wz, include_holes) {
                    best_y = Some(best_y.map_or(wy, |prev| prev.max(wy)));
                }
            }
            out.push(best_y.unwrap_or(f32::NAN));
        }
        out
    }

    /// Batch-projects flattened `[x0, z0, x1, z1, ...]` coordinates onto active terrain colliders
    /// using outward triangle-normal bias (`P + n * normal_bias`) with concave/ravine anti-penetration
    /// clamping so steep (`>75°`) cliff brush halos never clip into terrain faces.
    ///
    /// Returns 4 floats per input pair: `[px, py, pz, ground_y]` (all `f32::NAN` when outside every terrain).
    #[must_use]
    pub fn sample_3d_terrain_surface_points(
        &self,
        xz_pairs: &[f32],
        normal_bias: f32,
        include_holes: bool,
    ) -> Vec<f32> {
        let count = xz_pairs.len() / 2;
        let bias = if normal_bias.is_finite() {
            normal_bias.clamp(0.0, 10.0)
        } else {
            0.22
        };
        let sample_max_y = |qx: f32, qz: f32| -> Option<f32> {
            let mut best_y: Option<f32> = None;
            for collider in &self.terrain_colliders {
                if let Some(wy) = collider.sample_world_height(qx, qz, include_holes) {
                    best_y = Some(best_y.map_or(wy, |prev| prev.max(wy)));
                }
            }
            best_y
        };
        let mut out = Vec::with_capacity(count * 4);
        for pair in xz_pairs.as_chunks::<2>().0 {
            let wx = pair[0];
            let wz = pair[1];
            let mut best: Option<(f32, [f32; 3])> = None;
            for collider in &self.terrain_colliders {
                if let Some((wy, wn)) =
                    collider.sample_world_height_and_normal(wx, wz, include_holes)
                    && best.as_ref().is_none_or(|(prev_y, _)| wy > *prev_y)
                {
                    best = Some((wy, wn));
                }
            }
            if let Some((wy, wn)) = best {
                let n = Vec3::from_array(wn);
                let mut px = wx + n.x * bias;
                let mut py = wy + n.y * bias;
                let mut pz = wz + n.z * bias;
                // Guard against narrow V-ravine or opposing cliff wall penetration after horizontal normal shift.
                if let Some(hs) = sample_max_y(px, pz)
                    && py < hs + bias * 0.5
                {
                    py = hs + bias * 0.5;
                }
                if let Some(hm) = sample_max_y(0.5 * (wx + px), 0.5 * (wz + pz))
                    && py < hm + bias * 0.35
                {
                    py = hm + bias * 0.35;
                }
                if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
                    px = wx;
                    py = wy + bias;
                    pz = wz;
                }
                out.extend_from_slice(&[px, py, pz, wy]);
            } else {
                out.extend_from_slice(&[f32::NAN, f32::NAN, f32::NAN, f32::NAN]);
            }
        }
        out
    }

    /// Formats a stable key identifying a 3D-bound floating popup instance.
    #[must_use]
    pub fn popup_dismiss_key(scope_key: &str, node_id: &str, item_key: Option<&str>) -> String {
        match item_key {
            Some(k) if !k.is_empty() => format!("{scope_key}|{node_id}|{k}"),
            _ => format!("{scope_key}|{node_id}|"),
        }
    }

    /// Returns whether the floating popup for `(scope_key, node_id, item_key)` was dismissed via `×`.
    #[must_use]
    pub fn is_popup_dismissed(
        &self,
        scope_key: &str,
        node_id: &str,
        item_key: Option<&str>,
    ) -> bool {
        if self.dismissed_popups.is_empty() {
            return false;
        }
        let key = Self::popup_dismiss_key(scope_key, node_id, item_key);
        self.dismissed_popups.contains(&key)
    }

    /// Marks the floating popup for `(scope_key, node_id, item_key)` as dismissed.
    pub fn dismiss_popup(&mut self, scope_key: &str, node_id: &str, item_key: Option<&str>) {
        let key = Self::popup_dismiss_key(scope_key, node_id, item_key);
        if self.dismissed_popups.insert(key) {
            self.dirty_draw = true;
        }
    }

    /// Clears any dismissed popup state for `node_id` (or its ancestor nodes) so clicking the
    /// target object or any inline sub-mesh reopens its bound floating popup.
    pub fn reopen_node_popups(&mut self, node_id: &str) {
        let mut needles: Vec<String> = vec![format!("|{node_id}|")];
        let mut cur_id = Some(node_id.to_owned());
        let twin_docs = self.doc.active_board.twin_scene_doc.iter().chain(
            self.doc.active_board.layers.iter().filter_map(|l| {
                l.twin_scene
                    .as_ref()
                    .and_then(|b| b.twin_scene_doc.as_ref())
            }),
        );
        for twin_doc in twin_docs {
            for _ in 0..8 {
                let Some(ref cid) = cur_id else {
                    break;
                };
                let Some(parent_id) = twin_doc
                    .nodes
                    .iter()
                    .find(|n| n.id == *cid)
                    .and_then(|n| n.parent_id.clone())
                    .filter(|pid| pid != cid)
                else {
                    break;
                };
                let needle = format!("|{parent_id}|");
                if !needles.contains(&needle) {
                    needles.push(needle);
                }
                cur_id = Some(parent_id);
            }
            cur_id = Some(node_id.to_owned());
        }
        let before = self.dismissed_popups.len();
        self.dismissed_popups
            .retain(|k| !needles.iter().any(|needle| k.contains(needle)));
        if self.dismissed_popups.len() != before {
            self.dirty_draw = true;
        }
    }

    /// Synchronizes live animated node & `camera-path` poses into active [`CameraSolverState`]s.
    pub fn sync_live_animation_poses(
        &mut self,
        node_poses: FxHashMap<String, ([f32; 3], f32)>,
        camera_poses: FxHashMap<String, ([f32; 3], [f32; 3])>,
    ) {
        let cam_map: FxHashMap<String, CameraPose> = camera_poses
            .into_iter()
            .map(|(k, (position, target))| (k, CameraPose { position, target }))
            .collect();
        if !node_poses.is_empty() || !cam_map.is_empty() {
            self.dirty_draw = true;
        }
        self.live_node_positions = node_poses
            .iter()
            .map(|(k, (pos, _))| (k.clone(), *pos))
            .collect();
        for solver in self.embedded_solvers.values_mut() {
            solver.set_live_animation_poses(node_poses.clone(), cam_map.clone());
        }
        self.camera_solver
            .set_live_animation_poses(node_poses, cam_map);
    }

    fn point_in_xz_polygon(px: f32, pz: f32, polygon: &[[f64; 3]]) -> bool {
        if polygon.len() < 3 {
            return false;
        }
        let mut inside = false;
        let mut j = polygon.len() - 1;
        for (i, pi) in polygon.iter().enumerate() {
            let pj = &polygon[j];
            let xi = pi[0] as f32;
            let zi = pi[2] as f32;
            let xj = pj[0] as f32;
            let zj = pj[2] as f32;
            let intersects = ((zi > pz) != (zj > pz))
                && (px
                    < (xj - xi) * (pz - zi) / ((zj - zi).abs().max(1e-6) * (zj - zi).signum())
                        + xi);
            if intersects {
                inside = !inside;
            }
            j = i;
        }
        inside
    }

    /// Ray-picks a visible, selectable v2 node in `SceneView::Scene` using resolved `node_world_bounds`
    /// when available, falling back to `[position, v2_node_aabb_size]`.
    #[must_use]
    pub fn pick_3d_v2_node(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
    ) -> Option<(String, [f32; 3], f32, Option<String>)> {
        self.pick_3d_v2_node_filtered(ray_origin, ray_dir, false)
    }

    fn is_non_visual_pick_helper(
        node: &TwinSceneNode,
        has_world_bounds: bool,
        has_children: bool,
    ) -> bool {
        matches!(
            node.kind,
            TwinNodeKind::LayerAnimation
                | TwinNodeKind::ExplodeAnimation
                | TwinNodeKind::PathAnimation
                | TwinNodeKind::CarouselAnimation
                | TwinNodeKind::Panorama
        ) || (node.kind == TwinNodeKind::ParticleSystem && has_children && !has_world_bounds)
            || (node.kind == TwinNodeKind::TransformGroup
                && (!has_world_bounds
                    || has_children
                    || matches!(
                        node.extra_props.get("isBuiltinGroup"),
                        Some(TwinPropValue::Bool(true))
                    )
                    || matches!(
                        node.extra_props.get("isMap3dChild"),
                        Some(TwinPropValue::Bool(true))
                    )))
            || (!Self::is_map3d_mesh_node(node)
                && matches!(
                    node.extra_props.get("isMap3d"),
                    Some(TwinPropValue::Bool(true))
                ))
            || matches!(
                node.extra_props.get("isMap3dVizOverlay"),
                Some(TwinPropValue::Bool(true))
            )
            || matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s))
                    if matches!(s.as_str(), "ao-region" | "ao-area" | "particle-manager")
            )
    }

    fn is_material_pick_helper(
        node: &TwinSceneNode,
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
    ) -> bool {
        let is_non_mesh_kind = matches!(
            node.kind,
            TwinNodeKind::TransformGroup
                | TwinNodeKind::LayerAnimation
                | TwinNodeKind::ExplodeAnimation
                | TwinNodeKind::PathAnimation
                | TwinNodeKind::CarouselAnimation
                | TwinNodeKind::SpotLight
                | TwinNodeKind::PointLight
                | TwinNodeKind::VolumetricCloud
                | TwinNodeKind::Panorama
        );
        if is_non_mesh_kind {
            return true;
        }
        let is_ao_piece = matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        );
        if is_ao_piece {
            return true;
        }
        node.material_id.as_deref().is_some_and(|id| {
            twin_doc
                .materials
                .iter()
                .find(|m| m.id == id)
                .is_some_and(|m| m.kind == digitaltwin_scene::TwinMaterialKind::AoRegion)
        })
    }

    pub(crate) fn marker_label_at(
        &self,
        layer_id: &str,
        x: f32,
        y: f32,
    ) -> Option<&MarkerLabelHit> {
        self.marker_label_hits
            .iter()
            .rev()
            .find(|hit| hit.layer_id == layer_id && hit.rect.contains(pos2(x, y)))
    }

    pub(crate) fn marker_at(&self, layer_id: &str, x: f32, y: f32) -> Option<(&str, &str)> {
        if let Some(label) = self.marker_label_at(layer_id, x, y) {
            return Some((&label.node_id, &label.item_key));
        }
        let frame = self.marker_billboards.as_ref()?;
        let point = pos2(x, y);
        if frame.layer_id != layer_id
            || !frame.viewport.contains(point)
            || frame.panels.iter().any(|panel| panel.contains(point))
        {
            return None;
        }
        let local = point - frame.viewport.min;
        let hit = nearest_marker(&frame.candidates, [local.x, local.y])?;
        (!hit.disable_click).then_some((&hit.node_id, &hit.item_key))
    }

    /// Returns an editor interaction target without changing selection or dispatching a click.
    /// Nested objects use the same layer-qualified IDs as the interaction inspector.
    #[must_use]
    pub fn pick_interaction_target(
        &self,
        x: f32,
        y: f32,
        layers_only: bool,
        mesh_picker: &InteractionMeshPicker<'_>,
    ) -> Option<String> {
        if self.doc.mode != RenderMode::Editor || !x.is_finite() || !y.is_finite() {
            return None;
        }
        let board = &self.doc.active_board;
        if board.view != SceneView::Board {
            if let Some((node_id, _)) = self.marker_at("", x, y) {
                return Some(node_id.to_owned());
            }
            let (origin, direction) = self.viewport_ray(x, y)?;
            return Self::pick_embedded_target(
                board,
                &self.node_world_bounds,
                origin,
                direction,
                false,
                Some(mesh_picker),
            )
            .map(|hit| hit.0);
        }
        let settings = &board.settings;
        let transform = compute_artboard_viewport(
            self.viewport_size,
            [settings.width_px, settings.height_px],
            self.doc.mode,
            settings.display_mode,
            self.doc.zoom,
            self.doc.pan_offset,
        );
        let index = hit_test_editor_2d_layers(
            &board.layers,
            transform.viewport_to_board_point(x, y),
            settings.width_px,
            settings.height_px,
        )?;
        let layer = &board.layers[index];
        if !layers_only
            && let Some((slot_id, rect)) =
                Self::embedded_layer_viewport_hit(transform, board, layer)
            && let Some(sub) = layer.twin_scene.as_deref()
        {
            if let Some((node_id, _)) = self.marker_at(&slot_id, x, y) {
                return Some(format!("{slot_id}::{node_id}"));
            }
            let projection = self.embedded_projection_params(&slot_id, sub, [rect[2], rect[3]]);
            if let Some((origin, direction)) =
                Self::viewport_ray_for_rect(rect, sub.camera, &projection, x, y)
                && let Some((id, _, _, _)) = Self::pick_embedded_target(
                    sub,
                    &self.node_world_bounds,
                    origin,
                    direction,
                    false,
                    Some(mesh_picker),
                )
            {
                return Some(format!("{slot_id}::{id}"));
            }
        }
        Some(layer.id.clone())
    }

    /// Ray-picks the nearest visible 3D material-capable node under viewport `(x, y)` pixels.
    /// When `include_non_selectable` is `true`, non-selectable meshes (like the default ground plane) are included,
    /// while non-mesh helper nodes (groups, animations, lights, clouds, panoramas, and AO regions) are skipped.
    /// Also checks unpaired visible 3D cuboid layers in `active_board.layers`.
    #[must_use]
    pub fn pick_3d_node_at(&self, x: f32, y: f32, include_non_selectable: bool) -> Option<String> {
        let (ray_origin, ray_dir) = self.viewport_ray(x, y)?;
        let mut best: Option<(String, f32)> = self
            .pick_3d_v2_node_inner(ray_origin, ray_dir, false, include_non_selectable, true)
            .map(|(id, _, dist, _)| (id, dist));
        let paired_layer_ids: HashSet<&str> = self
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .map(|doc| {
                doc.nodes
                    .iter()
                    .filter_map(|n| match n.extra_props.get("sourceLayerId") {
                        Some(TwinPropValue::Str(sid)) if !sid.is_empty() => Some(sid.as_str()),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        for layer in &self.doc.active_board.layers {
            let non_selectable = layer.locked || layer.preset_id.as_deref() == Some("3d-ground");
            if layer.hidden
                || (!include_non_selectable && non_selectable)
                || paired_layer_ids.contains(layer.id.as_str())
            {
                continue;
            }
            if let Some(dist) = ray_aabb_intersect(ray_origin, ray_dir, layer.center, layer.size)
                && best.as_ref().is_none_or(|(_, d)| dist + 1e-4 < *d)
            {
                best = Some((layer.id.clone(), dist));
            }
        }
        best.map(|(id, _)| id)
    }

    fn pick_sky_background_for_doc(
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
    ) -> Option<(String, [f32; 3], f32, Option<String>)> {
        let hit_at = |dist: f32| {
            [
                ray_origin[0] + ray_dir[0] * dist,
                ray_origin[1] + ray_dir[1] * dist,
                ray_origin[2] + ray_dir[2] * dist,
            ]
        };
        if let Some((node_id, dist)) =
            crate::env::panorama_sky::resolve_pickable_panorama_node(twin_doc)
        {
            return Some((node_id, hit_at(dist), dist, None));
        }
        if !crate::env::panorama_sky::has_active_panorama_node(twin_doc) && twin_doc.sky.allow_pick
        {
            let dist = if twin_doc.sky.pick_distance.is_finite() {
                twin_doc.sky.pick_distance.max(1.0)
            } else {
                200.0
            };
            return Some(("__sky__".to_owned(), hit_at(dist), dist, None));
        }
        None
    }

    fn pick_priority_tier(kind: TwinNodeKind) -> u8 {
        match kind {
            TwinNodeKind::TransformGroup => 1,
            _ => 0,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_tiles3d_monomer_and_hit(
        node: &TwinSceneNode,
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        origin_llh: [f64; 3],
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        raw_dist: f32,
        raw_hit: [f32; 3],
        hover_only: bool,
    ) -> (f32, [f32; 3], Option<String>) {
        let Some(TwinNodePayload::Tiles3d { monomers, .. }) = &node.payload else {
            return (raw_dist, raw_hit, None);
        };
        let root_world_pos =
            crate::postfx::resolve_node_enu_position(node, &twin_doc.scene_settings.world_origin);
        for m in monomers.iter().filter(|m| !hover_only || m.listen_hover) {
            let local_poly = crate::gis::monomer::localize_monomer_polygon(
                &m.polygon,
                origin_llh,
                root_world_pos,
            );
            let poly_y = local_poly
                .iter()
                .map(|p| p[1] as f32)
                .find(|y| y.is_finite())
                .unwrap_or(0.0);
            let plane_y = root_world_pos.y + poly_y;
            let candidate_hit = ray_plane_y_intersect(ray_origin, ray_dir, plane_y)
                .or_else(|| (raw_dist > 1e-4).then_some(raw_hit));
            if let Some(mono_hit) = candidate_hit
                && Self::point_in_xz_polygon(
                    mono_hit[0] - root_world_pos.x,
                    mono_hit[2] - root_world_pos.z,
                    &local_poly,
                )
            {
                if raw_dist <= 1e-4 {
                    let plane_dist = ((mono_hit[0] - ray_origin[0]) * ray_dir[0]
                        + (mono_hit[1] - ray_origin[1]) * ray_dir[1]
                        + (mono_hit[2] - ray_origin[2]) * ray_dir[2])
                        .max(0.0);
                    return (plane_dist, mono_hit, Some(m.id.clone()));
                }
                return (raw_dist, raw_hit, Some(m.id.clone()));
            }
        }
        if raw_dist <= 1e-4
            && let Some(ground_hit) = ray_plane_y_intersect(ray_origin, ray_dir, root_world_pos.y)
        {
            let plane_dist = ((ground_hit[0] - ray_origin[0]) * ray_dir[0]
                + (ground_hit[1] - ray_origin[1]) * ray_dir[1]
                + (ground_hit[2] - ray_origin[2]) * ray_dir[2])
                .max(0.0);
            return (plane_dist, ground_hit, None);
        }
        (raw_dist, raw_hit, None)
    }

    fn pick_3d_v2_node_filtered(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        hover_only: bool,
    ) -> Option<(String, [f32; 3], f32, Option<String>)> {
        self.pick_3d_v2_node_inner(ray_origin, ray_dir, hover_only, false, false)
    }

    fn point_in_ring_f32(px: f32, pz: f32, ring: &[[f32; 2]]) -> bool {
        if ring.len() < 3 {
            return false;
        }
        let mut inside = false;
        let mut j = ring.len() - 1;
        for (i, pi) in ring.iter().enumerate() {
            let pj = ring[j];
            let (xi, zi) = (pi[0], pi[1]);
            let (xj, zj) = (pj[0], pj[1]);
            let dz = zj - zi;
            let intersects = ((zi > pz) != (zj > pz)) && (px < (xj - xi) * (pz - zi) / dz + xi);
            if intersects {
                inside = !inside;
            }
            j = i;
        }
        inside
    }

    fn point_in_map3d_node_local_xz(node: &TwinSceneNode, lx: f32, lz: f32) -> bool {
        let Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::PolygonPlane,
            polygon_points,
            ..
        }) = &node.payload
        else {
            return false;
        };
        let mut outer_rings: Vec<Vec<[f32; 2]>> = Vec::new();
        if polygon_points.len() >= 3 {
            outer_rings.push(polygon_points.clone());
        }
        if let Some(TwinPropValue::FloatList(flat)) = node.extra_props.get("mapExtraPolygons") {
            let mut cursor = 0_usize;
            while cursor < flat.len() {
                let count = flat[cursor].round().max(0.0) as usize;
                cursor += 1;
                if count < 3 || cursor + count * 2 > flat.len() {
                    break;
                }
                let mut ring_buf: Vec<[f32; 2]> = Vec::with_capacity(count);
                for idx in 0..count {
                    ring_buf.push([
                        flat[cursor + idx * 2] as f32,
                        flat[cursor + idx * 2 + 1] as f32,
                    ]);
                }
                cursor += count * 2;
                outer_rings.push(ring_buf);
            }
        }
        if outer_rings.is_empty() {
            return false;
        }
        let mut holes_by_ring: Vec<Vec<Vec<[f32; 2]>>> = vec![Vec::new(); outer_rings.len()];
        if let Some(TwinPropValue::FloatList(flat)) = node.extra_props.get("mapPolygonHoles") {
            let mut cursor = 0_usize;
            while cursor + 2 <= flat.len() {
                let owner_f = flat[cursor];
                let count_f = flat[cursor + 1];
                cursor += 2;
                if !owner_f.is_finite()
                    || owner_f < 0.0
                    || !count_f.is_finite()
                    || count_f < 3.0
                    || count_f > 20_000.0
                {
                    break;
                }
                let owner = owner_f.round() as usize;
                let count = count_f.round() as usize;
                if cursor + count * 2 > flat.len() {
                    break;
                }
                let mut hole_buf: Vec<[f32; 2]> = Vec::with_capacity(count);
                for idx in 0..count {
                    hole_buf.push([
                        flat[cursor + idx * 2] as f32,
                        flat[cursor + idx * 2 + 1] as f32,
                    ]);
                }
                cursor += count * 2;
                if hole_buf.len() >= 3 && owner < holes_by_ring.len() {
                    holes_by_ring[owner].push(hole_buf);
                }
            }
        }
        for (ring_idx, outer) in outer_rings.iter().enumerate() {
            if Self::point_in_ring_f32(lx, lz, outer)
                && !holes_by_ring[ring_idx]
                    .iter()
                    .any(|hole| Self::point_in_ring_f32(lx, lz, hole))
            {
                return true;
            }
        }
        false
    }

    fn map3d_part_priority_tier(node: &TwinSceneNode) -> u8 {
        match node.extra_props.get("mapMeshPart") {
            Some(TwinPropValue::Str(s)) => match s.as_str() {
                "surface" => 0,
                "side" => 1,
                "border" => 2,
                "glow" => 3,
                _ => 0,
            },
            _ => Self::pick_priority_tier(node.kind),
        }
    }

    /// Exact polygon ray hit-test for `3D地图` `PolygonPlane` meshes in full ancestor-chain local space,
    /// avoiding rectangular AABB overlap bleed between neighboring irregular prefectures/provinces.
    fn ray_hit_map3d_polygon_mesh(
        twin_doc: &digitaltwin_scene::TwinSceneDocument,
        node: &TwinSceneNode,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
    ) -> Option<(f32, [f32; 3])> {
        let TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::PolygonPlane,
            polygon_points,
            height,
            ..
        } = node.payload.as_ref()?
        else {
            return None;
        };
        if polygon_points.len() < 3 {
            return None;
        }
        let world_mat = Self::v2_node_world_mat4(twin_doc, node);
        if world_mat.determinant().abs() < 1e-10 {
            return None;
        }
        let inv = world_mat.inverse();
        let ro_w = Vec3::from_array(ray_origin);
        let rd_w = Vec3::from_array(ray_dir).normalize_or_zero();
        if rd_w.length_squared() < 1e-6 {
            return None;
        }
        let l_ro = inv.transform_point3(ro_w);
        let l_rd = inv.transform_vector3(rd_w);
        if !l_ro.is_finite() || !l_rd.is_finite() || l_rd.y.abs() < 1e-6 {
            return None;
        }
        let relief = match node.extra_props.get("mapRelief") {
            Some(TwinPropValue::Float(v)) if v.is_finite() && *v > 0.0 => *v as f32,
            _ => 0.0,
        };
        let h = height.max(0.02);
        let candidate_ys = [h + relief * 0.35, h, 0.0_f32];
        let mut best: Option<(f32, [f32; 3])> = None;
        for plane_y in candidate_ys {
            let t_local = (plane_y - l_ro.y) / l_rd.y;
            if !t_local.is_finite() || t_local < 0.0 {
                continue;
            }
            let local_hit = l_ro + l_rd * t_local;
            if !Self::point_in_map3d_node_local_xz(node, local_hit.x, local_hit.z) {
                continue;
            }
            let world_hit = world_mat.transform_point3(local_hit);
            if !world_hit.is_finite() {
                continue;
            }
            let world_dist = (world_hit - ro_w).dot(rd_w);
            if world_dist >= 0.0 && best.is_none_or(|(d, _)| world_dist < d) {
                best = Some((world_dist, world_hit.to_array()));
            }
        }
        best
    }

    fn is_map3d_mesh_node(node: &TwinSceneNode) -> bool {
        matches!(
            node.extra_props.get("isMap3dMesh"),
            Some(TwinPropValue::Bool(true))
        ) || (node.kind == TwinNodeKind::Primitive
            && matches!(
                node.extra_props.get("isMap3dChild"),
                Some(TwinPropValue::Bool(true))
            ))
    }

    fn pick_3d_editor_map3d_node(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
    ) -> Option<(String, f32)> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_ref()?;
        let world_origin = &twin_doc.scene_settings.world_origin;
        let node_by_id: HashMap<&str, &TwinSceneNode> = twin_doc
            .nodes
            .iter()
            .filter(|n| !n.id.is_empty())
            .map(|n| (n.id.as_str(), n))
            .collect();
        let mut best: Option<(&TwinSceneNode, Option<&TwinSceneNode>, u8, f32)> = None;

        for node in &twin_doc.nodes {
            if !Self::is_map3d_mesh_node(node) {
                continue;
            }
            if matches!(
                node.extra_props.get("mapMeshPart"),
                Some(TwinPropValue::Str(s)) if s == "glow"
            ) {
                continue;
            }
            // Verify visibility, city origin, and unlocked status across full ancestor chain.
            let mut cur = node;
            let mut blocked = false;
            let mut forced_root: Option<&TwinSceneNode> = None;
            for _ in 0..16 {
                if !cur.visible
                    || !crate::postfx::matches_city_origin(cur, world_origin)
                    || matches!(
                        cur.extra_props.get("locked"),
                        Some(TwinPropValue::Bool(true))
                    )
                {
                    blocked = true;
                    break;
                }
                if matches!(
                    cur.extra_props.get("isMap3d"),
                    Some(TwinPropValue::Bool(true))
                ) {
                    let show_children = match cur
                        .extra_props
                        .get("show-children")
                        .or_else(|| cur.extra_props.get("showSubElements"))
                    {
                        Some(TwinPropValue::Bool(b)) => *b,
                        Some(TwinPropValue::Str(s)) => s != "false" && s != "0",
                        _ => match &cur.payload {
                            Some(TwinNodePayload::GltfModel {
                                show_sub_elements, ..
                            }) => *show_sub_elements,
                            _ => true,
                        },
                    };
                    if !show_children {
                        forced_root = Some(cur);
                    }
                }
                let Some(pid) = cur.parent_id.as_deref().filter(|p| *p != cur.id) else {
                    break;
                };
                let Some(parent) = node_by_id.get(pid).copied() else {
                    break;
                };
                cur = parent;
            }
            if blocked {
                continue;
            }

            let Some((dist, _)) =
                Self::ray_hit_map3d_polygon_mesh(twin_doc, node, ray_origin, ray_dir)
            else {
                continue;
            };
            let tier = Self::map3d_part_priority_tier(node);
            if best.is_none_or(|(_, _, best_tier, best_dist)| {
                dist + 0.05 < best_dist || ((dist - best_dist).abs() <= 0.05 && tier < best_tier)
            }) {
                best = Some((node, forced_root, tier, dist));
            }
        }

        let (hit_mesh, forced_root, _, dist) = best?;
        if let Some(root) = forced_root {
            return Some((root.id.clone(), dist));
        }
        // Shanhaibi 1:1 editor region selection:
        // First click on a prefecture selects its region `模型组` (`subGroup`) so the gizmo
        // moves the whole region (surface + side + border). Re-clicking an already-selected
        // region group drills down to the leaf `网格模型` (`hit_mesh`).
        let sub_group = hit_mesh
            .parent_id
            .as_deref()
            .and_then(|pid| node_by_id.get(pid).copied())
            .filter(|parent| {
                parent.kind == TwinNodeKind::TransformGroup
                    && matches!(
                        parent.extra_props.get("isMap3dChild"),
                        Some(TwinPropValue::Bool(true))
                    )
                    && parent.extra_props.contains_key("mapSubRegionName")
                    && parent
                        .parent_id
                        .as_deref()
                        .and_then(|gp| node_by_id.get(gp).copied())
                        .is_some_and(|gp| gp.extra_props.contains_key("mapSubRegionName"))
            });
        let target_id = match sub_group {
            Some(group) => {
                let already_selected_group =
                    self.doc.selected_ids.len() == 1 && self.doc.selected_ids[0] == group.id;
                if already_selected_group {
                    hit_mesh.id.clone()
                } else {
                    group.id.clone()
                }
            }
            None => hit_mesh.id.clone(),
        };
        Some((target_id, dist))
    }

    fn resolve_pickable_v2_target<'a>(
        node: &'a TwinSceneNode,
        node_by_id: &HashMap<&'a str, &'a TwinSceneNode>,
        origin: &digitaltwin_scene::TwinWorldOriginSettings,
    ) -> Option<&'a TwinSceneNode> {
        let mut cur = node;
        let mut forced_root: Option<&'a TwinSceneNode> = None;
        let mut first_selectable: Option<&'a TwinSceneNode> = None;
        for _ in 0..16 {
            if !cur.visible || !crate::postfx::matches_city_origin(cur, origin) {
                return None;
            }
            if first_selectable.is_none()
                && cur.selectable
                && !matches!(
                    cur.extra_props.get("isBuiltinGroup"),
                    Some(TwinPropValue::Bool(true))
                )
                && !matches!(
                    cur.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s == "model-manager-v2"
                )
            {
                first_selectable = Some(cur);
            }
            if matches!(
                cur.extra_props.get("isMap3d"),
                Some(TwinPropValue::Bool(true))
            ) {
                let show_children = match cur
                    .extra_props
                    .get("show-children")
                    .or_else(|| cur.extra_props.get("showSubElements"))
                {
                    Some(TwinPropValue::Bool(b)) => *b,
                    Some(TwinPropValue::Str(s)) => s != "false" && s != "0",
                    _ => match &cur.payload {
                        Some(TwinNodePayload::GltfModel {
                            show_sub_elements, ..
                        }) => *show_sub_elements,
                        _ => true,
                    },
                };
                if !show_children {
                    forced_root = Some(cur);
                }
            }
            let Some(pid) = cur.parent_id.as_deref().filter(|p| *p != cur.id) else {
                break;
            };
            let Some(parent) = node_by_id.get(pid).copied() else {
                break;
            };
            cur = parent;
        }
        if let Some(root) = forced_root {
            Some(root)
        } else if node.selectable {
            Some(node)
        } else if let Some(sel_anc) = first_selectable {
            Some(sel_anc)
        } else {
            Some(node)
        }
    }

    fn pick_3d_v2_node_inner(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        hover_only: bool,
        include_non_selectable: bool,
        exclude_material_helpers: bool,
    ) -> Option<(String, [f32; 3], f32, Option<String>)> {
        type PickCandidate = (String, u8, f32, [f32; 3], Option<String>);
        let twin_doc = self.doc.active_board.twin_scene_doc.as_ref()?;
        let world_origin = &twin_doc.scene_settings.world_origin;
        let origin_llh = crate::postfx::quality::resolve_world_origin_llh(world_origin);
        let node_by_id: HashMap<&str, &TwinSceneNode> = twin_doc
            .nodes
            .iter()
            .filter(|n| !n.id.is_empty())
            .map(|n| (n.id.as_str(), n))
            .collect();
        let parent_ids: HashSet<&str> = twin_doc
            .nodes
            .iter()
            .filter_map(|n| {
                n.parent_id
                    .as_deref()
                    .filter(|pid| !pid.is_empty() && *pid != n.id)
            })
            .collect();
        let mut best: Option<PickCandidate> = None;
        for node in &twin_doc.nodes {
            let Some(effective_target) =
                Self::resolve_pickable_v2_target(node, &node_by_id, world_origin)
            else {
                continue;
            };
            if !include_non_selectable && !effective_target.selectable {
                continue;
            }
            let bounds = self.node_world_bounds.get(&node.id);
            let skip = if exclude_material_helpers {
                Self::is_material_pick_helper(node, twin_doc)
            } else {
                Self::is_non_visual_pick_helper(
                    node,
                    bounds.is_some(),
                    parent_ids.contains(node.id.as_str()),
                )
            };
            if skip {
                continue;
            }
            if Self::is_map3d_mesh_node(node) {
                let Some((dist, hit)) =
                    Self::ray_hit_map3d_polygon_mesh(twin_doc, node, ray_origin, ray_dir)
                else {
                    continue;
                };
                let tier = Self::map3d_part_priority_tier(node);
                let target_id = if include_non_selectable && exclude_material_helpers {
                    node.id.clone()
                } else {
                    effective_target.id.clone()
                };
                if best.as_ref().is_none_or(|(_, best_tier, d, _, _)| {
                    dist + 0.05 < *d || ((dist - *d).abs() <= 0.05 && tier < *best_tier)
                }) {
                    best = Some((target_id, tier, dist, hit, None));
                }
                continue;
            }
            let (center, size) = bounds
                .map_or((node.position, Self::v2_node_aabb_size(node)), |b| {
                    (b.center, b.size)
                });
            let tier = Self::pick_priority_tier(node.kind);
            if let Some(raw_dist) = ray_aabb_intersect(ray_origin, ray_dir, center, size) {
                let raw_hit = [
                    ray_origin[0] + ray_dir[0] * raw_dist,
                    ray_origin[1] + ray_dir[1] * raw_dist,
                    ray_origin[2] + ray_dir[2] * raw_dist,
                ];
                let (dist, hit, monomer_id) = Self::resolve_tiles3d_monomer_and_hit(
                    node, twin_doc, origin_llh, ray_origin, ray_dir, raw_dist, raw_hit, hover_only,
                );
                if best.as_ref().is_none_or(|(_, best_tier, d, _, _)| {
                    dist + 1e-4 < *d || ((dist - *d).abs() <= 1e-4 && tier < *best_tier)
                }) {
                    best = Some((effective_target.id.clone(), tier, dist, hit, monomer_id));
                }
            }
        }
        best.map(|(id, _, dist, hit, monomer_id)| (id, hit, dist, monomer_id))
    }

    fn pick_embedded_object_with_bounds(
        twin_board: &BoardLayerStack,
        node_world_bounds: &HashMap<String, NodeWorldBounds>,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        hover_only: bool,
    ) -> Option<(String, [f32; 3], f32, Option<String>)> {
        Self::pick_embedded_target(
            twin_board,
            node_world_bounds,
            ray_origin,
            ray_dir,
            hover_only,
            None,
        )
    }

    fn pick_embedded_target(
        twin_board: &BoardLayerStack,
        node_world_bounds: &HashMap<String, NodeWorldBounds>,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        hover_only: bool,
        mesh_picker: Option<&InteractionMeshPicker<'_>>,
    ) -> Option<(String, [f32; 3], f32, Option<String>)> {
        type PickCandidate = (String, u8, f32, [f32; 3], Option<String>);
        let mut best: Option<PickCandidate> = None;
        let paired_layer_ids: HashSet<&str> = twin_board
            .twin_scene_doc
            .as_ref()
            .map(|doc| {
                doc.nodes
                    .iter()
                    .filter_map(|n| match n.extra_props.get("sourceLayerId") {
                        Some(TwinPropValue::Str(sid)) if !sid.is_empty() => Some(sid.as_str()),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();

        if let Some(twin_doc) = twin_board.twin_scene_doc.as_ref() {
            let world_origin = &twin_doc.scene_settings.world_origin;
            let origin_llh = crate::postfx::quality::resolve_world_origin_llh(world_origin);
            let node_by_id: HashMap<&str, &TwinSceneNode> = twin_doc
                .nodes
                .iter()
                .filter(|n| !n.id.is_empty())
                .map(|n| (n.id.as_str(), n))
                .collect();
            let parent_ids: HashSet<&str> = twin_doc
                .nodes
                .iter()
                .filter_map(|n| {
                    n.parent_id
                        .as_deref()
                        .filter(|pid| !pid.is_empty() && *pid != n.id)
                })
                .collect();
            for node in &twin_doc.nodes {
                let Some(effective_target) =
                    Self::resolve_pickable_v2_target(node, &node_by_id, world_origin)
                else {
                    continue;
                };
                if mesh_picker.is_none() && !effective_target.selectable {
                    continue;
                }
                let bounds = node_world_bounds.get(&node.id);
                if Self::is_non_visual_pick_helper(
                    node,
                    bounds.is_some(),
                    parent_ids.contains(node.id.as_str()),
                ) {
                    continue;
                }
                if Self::is_map3d_mesh_node(node) {
                    let Some((dist, hit)) =
                        Self::ray_hit_map3d_polygon_mesh(twin_doc, node, ray_origin, ray_dir)
                    else {
                        continue;
                    };
                    let tier = Self::map3d_part_priority_tier(node);
                    if best.as_ref().is_none_or(|(_, best_tier, d, _, _)| {
                        dist + 0.05 < *d || ((dist - *d).abs() <= 0.05 && tier < *best_tier)
                    }) {
                        best = Some((effective_target.id.clone(), tier, dist, hit, None));
                    }
                    continue;
                }
                let (center, size) = bounds
                    .map_or((node.position, Self::v2_node_aabb_size(node)), |b| {
                        (b.center, b.size)
                    });
                let tier = Self::pick_priority_tier(node.kind);
                if let Some(raw_dist) = ray_aabb_intersect(ray_origin, ray_dir, center, size) {
                    let raw_dist = if node.kind == TwinNodeKind::GltfModel
                        && let Some(refine) = mesh_picker
                    {
                        let Some(hit) = refine(&node.id, ray_origin, ray_dir, raw_dist) else {
                            continue;
                        };
                        hit
                    } else {
                        raw_dist
                    };
                    let raw_hit = [
                        ray_origin[0] + ray_dir[0] * raw_dist,
                        ray_origin[1] + ray_dir[1] * raw_dist,
                        ray_origin[2] + ray_dir[2] * raw_dist,
                    ];
                    let (dist, hit, monomer_id) = Self::resolve_tiles3d_monomer_and_hit(
                        node, twin_doc, origin_llh, ray_origin, ray_dir, raw_dist, raw_hit,
                        hover_only,
                    );
                    if best.as_ref().is_none_or(|(_, best_tier, d, _, _)| {
                        dist + 1e-4 < *d || ((dist - *d).abs() <= 1e-4 && tier < *best_tier)
                    }) {
                        best = Some((effective_target.id.clone(), tier, dist, hit, monomer_id));
                    }
                }
            }
        }
        for layer in &twin_board.layers {
            if layer.hidden || layer.locked || paired_layer_ids.contains(layer.id.as_str()) {
                continue;
            }
            const LEGACY_LAYER_TIER: u8 = 2;
            if let Some(dist) = ray_aabb_intersect(ray_origin, ray_dir, layer.center, layer.size)
                && best.as_ref().is_none_or(|(_, best_tier, d, _, _)| {
                    dist + 1e-4 < *d
                        || ((dist - *d).abs() <= 1e-4 && LEGACY_LAYER_TIER < *best_tier)
                })
            {
                let hit = [
                    ray_origin[0] + ray_dir[0] * dist,
                    ray_origin[1] + ray_dir[1] * dist,
                    ray_origin[2] + ray_dir[2] * dist,
                ];
                best = Some((layer.id.clone(), LEGACY_LAYER_TIER, dist, hit, None));
            }
        }
        best.map(|(id, _, dist, hit, monomer_id)| (id, hit, dist, monomer_id))
    }

    /// Records a browser `keydown` (`KeyboardEvent.code`) and handles keyboard shortcuts.
    pub fn key_down(&mut self, code: &str, ctrl: bool, shift: bool, alt: bool) {
        let _ = (shift, alt);
        if code.is_empty() {
            return;
        }
        self.input_keys.pressed.insert(code.to_owned());
        self.input_keys.just_pressed.insert(code.to_owned());
        if code == "Escape" && self.input_keys.pointer_locked {
            self.set_pointer_lock(false);
        }
        if ctrl && code == "Period" {
            let evt = self.build_telemetry_updated_event(&FrameTelemetryInput::default());
            self.outgoing_events.push(evt);
        }
        self.dirty_draw = true;
    }

    /// Records a browser `keyup` (`KeyboardEvent.code`).
    pub fn key_up(&mut self, code: &str) {
        self.input_keys.pressed.remove(code);
        self.dirty_draw = true;
    }

    /// Returns `true` when the active 3D scene camera (`fps` or `walk`) enables pointer lock (`DEF-TWIN-16`).
    #[must_use]
    pub fn active_camera_requests_pointer_lock(&self) -> bool {
        self.active_scene_camera_def().is_some_and(|c| {
            matches!(c.kind, TwinCameraKind::Fps | TwinCameraKind::Walk)
                && c.collision.as_ref().is_some_and(|col| col.lock_pointer)
        })
    }

    /// Updates pointer-lock state and emits `PointerLockChanged`.
    pub fn set_pointer_lock(&mut self, locked: bool) {
        if !locked {
            self.pending_look_delta = [0.0, 0.0];
        }
        if self.input_keys.pointer_locked != locked {
            self.input_keys.pointer_locked = locked;
            let camera_id = self
                .active_camera_id
                .clone()
                .unwrap_or_else(|| "cam-main".to_owned());
            self.outgoing_events
                .push(CanvasEvent::PointerLockChanged { camera_id, locked });
            self.dirty_draw = true;
        }
    }

    fn should_accept_look_delta(&self) -> bool {
        if self.doc.active_board.view == SceneView::Scene {
            let active_cam = self.active_scene_camera_def();
            let is_cesium = active_cam.is_some_and(|c| c.kind == TwinCameraKind::Cesium)
                || self
                    .doc
                    .active_board
                    .twin_scene_doc
                    .as_ref()
                    .is_some_and(|t| t.scene_settings.use_cesium_camera);
            if is_cesium {
                return false;
            }
            return self.input_keys.pointer_locked
                || active_cam
                    .is_some_and(|c| matches!(c.kind, TwinCameraKind::Fps | TwinCameraKind::Walk));
        }
        let target_layer_id = self.embedded.active_layer_id.clone().or_else(|| {
            let vp_rect = Rect::from_min_size(
                Pos2::ZERO,
                vec2(
                    self.viewport_size[0].max(1.0),
                    self.viewport_size[1].max(1.0),
                ),
            );
            find_embedded_twin(&self.doc, vp_rect, self.last_transform)
                .map(|(l, _, _)| l.id.clone())
        });
        let Some(layer_id) = target_layer_id else {
            return false;
        };
        let Some(board) = self.find_embedded_board(&layer_id) else {
            return false;
        };
        let solver_id = self
            .embedded_solvers
            .get(&layer_id)
            .and_then(|s| s.active_camera_id.as_deref());
        let active_cam = resolve_active_camera(board.twin_scene_doc.as_ref(), solver_id);
        let is_cesium = active_cam.is_some_and(|c| c.kind == TwinCameraKind::Cesium)
            || board
                .twin_scene_doc
                .as_ref()
                .is_some_and(|t| t.scene_settings.use_cesium_camera);
        if is_cesium {
            return false;
        }
        self.input_keys.pointer_locked
            || active_cam
                .is_some_and(|c| matches!(c.kind, TwinCameraKind::Fps | TwinCameraKind::Walk))
    }

    /// Queues relative pointer movement deltas (`movementX`, `movementY`) for `Fps`/`Walk` or
    /// pointer-locked mouse look; drained by [`Self::step_camera_frame`], which emits `CameraChanged`.
    pub fn pointer_move_delta(&mut self, dx: f32, dy: f32) {
        if !dx.is_finite() || !dy.is_finite() || (dx.abs() <= 1e-4 && dy.abs() <= 1e-4) {
            return;
        }
        if self.should_accept_look_delta() {
            self.pending_look_delta[0] += dx;
            self.pending_look_delta[1] += dy;
            self.dirty_draw = true;
        }
    }

    /// Queues a binary asset payload (`.glb`, `.hdr`, `.3dl`, `.cube`, etc.) for engine consumption.
    pub fn queue_binary_asset(&mut self, key: String, mime: String, bytes: Vec<u8>) {
        self.pending_binary_assets.insert(key, (mime, bytes));
        self.scene_revision = self.scene_revision.wrapping_add(1);
        self.dirty_draw = true;
    }

    fn active_3d_board_mut(&mut self) -> Option<(&mut BoardLayerStack, Option<String>)> {
        if self.doc.active_board.view == SceneView::Scene {
            return Some((&mut self.doc.active_board, None));
        }
        let target_layer_id = self.embedded.active_layer_id.clone().or_else(|| {
            let vp_rect = Rect::from_min_size(
                Pos2::ZERO,
                vec2(
                    self.viewport_size[0].max(1.0),
                    self.viewport_size[1].max(1.0),
                ),
            );
            find_embedded_twin(&self.doc, vp_rect, self.last_transform)
                .map(|(l, _, _)| l.id.clone())
        })?;
        self.find_embedded_board_mut(&target_layer_id)
            .map(|b| (b, Some(target_layer_id)))
    }

    /// Activates the specified camera ID from `twin_scene_doc` and applies its pose.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the `camera_id` is not found.
    pub fn set_active_camera(&mut self, camera_id: &str) -> Result<(), String> {
        let (cam, embedded_layer_id) = {
            let Some((board, emb_id)) = self.active_3d_board_mut() else {
                return Err("当前不存在活跃的 3D 场景".to_owned());
            };
            let twin_doc = board
                .twin_scene_doc
                .as_mut()
                .ok_or_else(|| "当前 3D 场景缺少 v2 相机配置".to_owned())?;
            let cam = twin_doc
                .cameras
                .iter()
                .find(|c| c.id == camera_id)
                .ok_or_else(|| format!("未找到相机: {camera_id}"))?
                .clone();
            twin_doc.scene_settings.main_camera_id = Some(cam.id.clone());
            board.camera = cam.pose;
            (cam, emb_id)
        };

        self.active_camera_id = Some(cam.id.clone());
        self.fly_to = None;
        if let Some(layer_id) = embedded_layer_id {
            let twin_doc_ref = Self::find_embedded_board_in_doc(&self.doc, &layer_id)
                .and_then(|b| b.twin_scene_doc.as_ref());
            let solver = self
                .embedded_solvers
                .entry(layer_id.clone())
                .or_insert_with(|| CameraSolverState::new(cam.pose));
            solver.switch_camera(twin_doc_ref, &cam.id, cam.pose);
            let resolved_pose = solver.pose;
            if let Some(b_mut) = self.find_embedded_board_mut(&layer_id) {
                b_mut.camera = resolved_pose;
            }
            self.outgoing_events.push(CanvasEvent::CameraChanged {
                position: resolved_pose.position,
                target: resolved_pose.target,
                commit: true,
            });
        } else {
            self.camera_solver.switch_camera(
                self.doc.active_board.twin_scene_doc.as_ref(),
                &cam.id,
                cam.pose,
            );
            let resolved_pose = self.camera_solver.pose;
            self.doc.active_board.camera = resolved_pose;
            self.outgoing_events.push(CanvasEvent::CameraChanged {
                position: resolved_pose.position,
                target: resolved_pose.target,
                commit: true,
            });
        }
        self.scene_revision = self.scene_revision.wrapping_add(1);
        self.dirty_draw = true;
        Ok(())
    }

    /// Starts or restarts spline walk patrol on `camera_id` (or the active camera when `camera_id` is empty).
    pub fn start_walk_patrol(&mut self, camera_id: &str, loop_patrol: bool) {
        let trimmed = camera_id.trim();
        let active_override = self.active_camera_id.clone();
        let resolved = {
            let Some((board, emb_id)) = self.active_3d_board_mut() else {
                return;
            };
            let cam_match = board.twin_scene_doc.as_mut().and_then(|twin_doc| {
                let target_id = if !trimmed.is_empty() {
                    Some(trimmed.to_owned())
                } else {
                    active_override
                        .or_else(|| twin_doc.scene_settings.main_camera_id.clone())
                        .or_else(|| {
                            twin_doc
                                .cameras
                                .iter()
                                .find(|c| c.kind == TwinCameraKind::Walk)
                                .map(|c| c.id.clone())
                        })
                        .or_else(|| twin_doc.cameras.first().map(|c| c.id.clone()))
                }?;
                let cam = twin_doc.cameras.iter().find(|c| c.id == target_id)?.clone();
                if !trimmed.is_empty() {
                    twin_doc.scene_settings.main_camera_id = Some(cam.id.clone());
                }
                Some(cam)
            });
            (cam_match, emb_id, board.camera)
        };

        let (cam_opt, embedded_layer_id, current_pose) = resolved;
        let target_id_owned = cam_opt
            .as_ref()
            .map(|c| c.id.clone())
            .or_else(|| (!trimmed.is_empty()).then(|| trimmed.to_owned()));
        if let Some(id) = target_id_owned.as_ref()
            && !trimmed.is_empty()
        {
            self.active_camera_id = Some(id.clone());
        }
        self.fly_to = None;

        if let Some(layer_id) = embedded_layer_id {
            let twin_doc_ref = Self::find_embedded_board_in_doc(&self.doc, &layer_id)
                .and_then(|b| b.twin_scene_doc.as_ref());
            let solver = self
                .embedded_solvers
                .entry(layer_id.clone())
                .or_insert_with(|| CameraSolverState::new(current_pose));
            if let Some(cam) = cam_opt.as_ref()
                && solver.active_camera_id.as_deref() != Some(cam.id.as_str())
            {
                solver.switch_camera(twin_doc_ref, &cam.id, cam.pose);
            }
            solver.start_walk_patrol(target_id_owned.as_deref(), loop_patrol);
            let resolved_pose = solver.pose;
            if let Some(b_mut) = self.find_embedded_board_mut(&layer_id) {
                b_mut.camera = resolved_pose;
            }
        } else {
            if let Some(cam) = cam_opt.as_ref()
                && self.camera_solver.active_camera_id.as_deref() != Some(cam.id.as_str())
            {
                self.camera_solver.switch_camera(
                    self.doc.active_board.twin_scene_doc.as_ref(),
                    &cam.id,
                    cam.pose,
                );
            }
            self.camera_solver
                .start_walk_patrol(target_id_owned.as_deref(), loop_patrol);
            self.doc.active_board.camera = self.camera_solver.pose;
        }
        self.dirty_draw = true;
    }

    /// Smoothly flies the target camera (or active camera when `camera_id` is empty) to `preset_id`.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the target camera/preset is missing.
    pub fn fly_to_camera_preset(
        &mut self,
        camera_id: &str,
        preset_id: &str,
        duration_sec: Option<f32>,
    ) -> Result<(), String> {
        self.fly_to_camera_preset_eased(camera_id, preset_id, duration_sec, FlyToEasing::EaseOut)
    }

    /// Smoothly flies the target camera to `preset_id` using an explicit [`FlyToEasing`] curve.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the target camera/preset is missing.
    pub fn fly_to_camera_preset_eased(
        &mut self,
        camera_id: &str,
        preset_id: &str,
        duration_sec: Option<f32>,
        easing: FlyToEasing,
    ) -> Result<(), String> {
        let active_override = self.active_camera_id.clone();
        let (resolved_cam_id, cam_clone, preset, embedded_layer_id, current_pose, snap_switched) = {
            let Some((board, emb_id)) = self.active_3d_board_mut() else {
                return Err("当前不存在活跃的 3D 场景".to_owned());
            };
            let twin_doc = board
                .twin_scene_doc
                .as_mut()
                .ok_or_else(|| "当前 3D 场景缺少 v2 相机配置".to_owned())?;
            let resolved_cam_id_inner = if !camera_id.trim().is_empty() {
                camera_id.to_owned()
            } else if let Some(id) = active_override
                .or_else(|| twin_doc.scene_settings.main_camera_id.clone())
                .or_else(|| twin_doc.cameras.first().map(|c| c.id.clone()))
            {
                id
            } else {
                return Err("当前 3D 场景未配置相机".to_owned());
            };
            let cam = twin_doc
                .cameras
                .iter_mut()
                .find(|c| c.id == resolved_cam_id_inner)
                .ok_or_else(|| format!("未找到相机: {resolved_cam_id_inner}"))?;
            let preset = cam
                .presets
                .iter()
                .find(|p| p.id == preset_id || (!p.name.is_empty() && p.name == preset_id))
                .ok_or_else(|| format!("未找到视角预设: {preset_id}"))?
                .clone();
            let mut switched = false;
            if let Some(matched_idx) = match_fast3d_snapshot_index_for_preset(cam, preset_id)
                && cam.fast3d_index != Some(matched_idx)
            {
                cam.fast3d_index = Some(matched_idx);
                switched = true;
            }
            (
                resolved_cam_id_inner,
                cam.clone(),
                preset,
                emb_id,
                board.camera,
                switched,
            )
        };
        if snap_switched {
            self.scene_revision = self.scene_revision.wrapping_add(1);
        }
        let effective_duration = if self.light3d_active && snap_switched {
            Some(0.0)
        } else {
            duration_sec
        };

        let solver_events = if let Some(layer_id) = embedded_layer_id.as_ref() {
            let solver = self
                .embedded_solvers
                .entry(layer_id.clone())
                .or_insert_with(|| CameraSolverState::new(current_pose));
            solver.pose = current_pose;
            let evs = solver.start_fly_to_eased(
                resolved_cam_id,
                &preset,
                Some(layer_id.clone()),
                effective_duration,
                Some(&cam_clone),
                easing,
            );
            let next_pose = solver.pose;
            if let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
                board_mut.camera = next_pose;
            }
            self.sync_legacy_fly_to_from_embedded(layer_id);
            evs
        } else {
            self.camera_solver.pose = current_pose;
            let evs = self.camera_solver.start_fly_to_eased(
                resolved_cam_id,
                &preset,
                None,
                effective_duration,
                Some(&cam_clone),
                easing,
            );
            self.doc.active_board.camera = self.camera_solver.pose;
            self.sync_legacy_fly_to_from_solver();
            evs
        };

        if !solver_events.is_empty() {
            self.scene_revision = self.scene_revision.wrapping_add(1);
        }
        self.dirty_draw = true;
        self.push_solver_events(solver_events);
        Ok(())
    }

    /// Synchronizes an external CesiumJS camera pose into the active 3D scene camera
    /// (guarded per `E4`: only applies when `use_cesium_camera` is enabled or active camera is `Cesium`).
    pub fn set_cesium_camera_pose(&mut self, position: [f32; 3], target: [f32; 3]) {
        if !position.into_iter().chain(target).all(f32::is_finite) || position == target {
            return;
        }
        let next_pose = CameraPose { position, target };
        let active_override = self.active_camera_id.clone();
        let Some((board, embedded_layer_id)) = self.active_3d_board_mut() else {
            return;
        };
        let is_cesium_active = board.twin_scene_doc.as_ref().is_none_or(|doc| {
            doc.scene_settings.use_cesium_camera
                || resolve_active_camera(Some(doc), active_override.as_deref())
                    .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
        });
        if !is_cesium_active {
            // Still remember latest Cesium pose if user switches to Cesium next, without hijacking ArcRotate (`E4`).
            if let Some(layer_id) = embedded_layer_id {
                if let Some(solver) = self.embedded_solvers.get_mut(&layer_id) {
                    solver.cesium_override_pose = Some(next_pose);
                }
            } else {
                self.camera_solver.cesium_override_pose = Some(next_pose);
            }
            return;
        }

        board.camera = next_pose;
        self.fly_to = None;
        if let Some(layer_id) = embedded_layer_id {
            let solver = self
                .embedded_solvers
                .entry(layer_id)
                .or_insert_with(|| CameraSolverState::new(next_pose));
            solver.cesium_override_pose = Some(next_pose);
            solver.transition = None;
            solver.reset_to_pose(next_pose);
        } else {
            self.camera_solver.cesium_override_pose = Some(next_pose);
            self.camera_solver.transition = None;
            self.camera_solver.reset_to_pose(next_pose);
        }
        self.scene_revision = self.scene_revision.wrapping_add(1);
        self.dirty_draw = true;
        self.outgoing_events.push(CanvasEvent::CameraChanged {
            position: next_pose.position,
            target: next_pose.target,
            commit: true,
        });
    }

    fn resolve_target_board_id(&self, slot_id: &str) -> Result<Option<String>, String> {
        let trimmed = slot_id.trim();
        if self.doc.active_board.view == SceneView::Scene {
            if !trimmed.is_empty() && trimmed != self.doc.active_board.id {
                return Err(format!("未找到目标 3D 场景槽位: {slot_id}"));
            }
            return Ok(None);
        }
        if !trimmed.is_empty() {
            if self.find_embedded_board(trimmed).is_some() {
                return Ok(Some(trimmed.to_owned()));
            }
            return Err(format!("未找到目标 3D 场景槽位: {slot_id}"));
        }
        let resolved = self.embedded.active_layer_id.clone().or_else(|| {
            let vp_rect = Rect::from_min_size(
                Pos2::ZERO,
                vec2(
                    self.viewport_size[0].max(1.0),
                    self.viewport_size[1].max(1.0),
                ),
            );
            find_embedded_twin(&self.doc, vp_rect, self.last_transform)
                .map(|(l, _, _)| l.id.clone())
        });
        match resolved {
            Some(id) if self.find_embedded_board(&id).is_some() => Ok(Some(id)),
            _ => Err("当前不存在活跃的 3D 场景".to_owned()),
        }
    }

    fn resolve_marker_scope(
        &self,
        slot_id: &str,
    ) -> Result<(Option<String>, Option<String>), String> {
        let trimmed = slot_id.trim();
        if trimmed.is_empty() {
            return Ok((self.resolve_target_board_id("")?, None));
        }
        if let Ok(embedded_id) = self.resolve_target_board_id(trimmed) {
            return Ok((embedded_id, None));
        }
        let active_emb = self.resolve_target_board_id("")?;
        let board = match active_emb.as_deref() {
            Some(id) => self
                .find_embedded_board(id)
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &self.doc.active_board,
        };
        let twin_doc = board
            .twin_scene_doc
            .as_ref()
            .ok_or_else(|| "当前 3D 场景缺少 v2 节点配置".to_owned())?;
        let is_marker_node = twin_doc.nodes.iter().any(|n| {
            n.id == trimmed
                && (n.kind == TwinNodeKind::Marker
                    || matches!(n.payload, Some(TwinNodePayload::Marker { .. })))
        });
        if is_marker_node {
            Ok((active_emb, Some(trimmed.to_owned())))
        } else {
            Err(format!("未找到目标 3D 槽位或标牌节点: {slot_id}"))
        }
    }

    fn resolve_marker_target(
        &self,
        slot_id: &str,
        marker_id: &str,
    ) -> Result<ResolvedMarkerTarget, String> {
        let marker_trimmed = marker_id.trim();
        if marker_trimmed.is_empty() {
            return Err("标牌 ID 不能为空".to_owned());
        }
        let (embedded_layer_id, scoped_node_id) = self.resolve_marker_scope(slot_id)?;
        let board = match embedded_layer_id.as_deref() {
            Some(id) => self
                .find_embedded_board(id)
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &self.doc.active_board,
        };
        let twin_doc = board
            .twin_scene_doc
            .as_ref()
            .ok_or_else(|| "当前 3D 场景缺少 v2 节点配置".to_owned())?;

        let is_marker = |n: &TwinSceneNode| {
            n.kind == TwinNodeKind::Marker
                || matches!(n.payload, Some(TwinNodePayload::Marker { .. }))
        };

        let scoped_node = scoped_node_id
            .as_deref()
            .and_then(|nid| twin_doc.nodes.iter().find(|n| n.id == nid && is_marker(n)));

        let candidates: Vec<&TwinSceneNode> = match scoped_node {
            Some(n) => vec![n],
            None => twin_doc.nodes.iter().filter(|n| is_marker(n)).collect(),
        };

        for node in &candidates {
            let cfg = resolve_marker_config(node, &twin_doc.scene_settings.world_origin);
            let validated = deduplicate_marker_keys(&cfg.items, 0, &node.id);
            let effective_items = resolve_effective_marker_items(node, &validated.items);
            if let Some(item) = effective_items.iter().find(|it| it.key == marker_trimmed) {
                let world_pos = resolve_node_world_anchor(node, twin_doc)
                    + resolve_marker_item_local_pos(
                        item,
                        &twin_doc.scene_settings.world_origin,
                        cfg.mark_offset,
                    );
                return Ok(ResolvedMarkerTarget {
                    embedded_layer_id,
                    node_id: node.id.clone(),
                    item_key: item.key.clone(),
                    state_id: item.state_id.clone(),
                    simultaneous_select: cfg.simultaneous_select,
                    world_pos,
                });
            }
        }

        for node in &candidates {
            if node.id == marker_trimmed {
                let cfg = resolve_marker_config(node, &twin_doc.scene_settings.world_origin);
                let validated = deduplicate_marker_keys(&cfg.items, 0, &node.id);
                let effective_items = resolve_effective_marker_items(node, &validated.items);
                if let Some(item) = effective_items.first() {
                    let world_pos = resolve_node_world_anchor(node, twin_doc)
                        + resolve_marker_item_local_pos(
                            item,
                            &twin_doc.scene_settings.world_origin,
                            cfg.mark_offset,
                        );
                    return Ok(ResolvedMarkerTarget {
                        embedded_layer_id,
                        node_id: node.id.clone(),
                        item_key: item.key.clone(),
                        state_id: item.state_id.clone(),
                        simultaneous_select: cfg.simultaneous_select,
                        world_pos,
                    });
                }
            }
        }

        Err(format!("未找到标牌: {marker_id}"))
    }

    /// Synchronizes `MarkerSelected` / `MarkerDeselected` `DTEV` events drained from ECS
    /// [`crate::Pending3dEvents`] back into `selected_markers` without bumping
    /// `selected_markers_revision`, preventing 3D auto-select state from being clobbered.
    pub fn sync_marker_events_from_3d(&mut self, events: &[CanvasEvent]) {
        if events.is_empty() {
            return;
        }
        let twin_doc = self.active_twin_settings().cloned();
        for evt in events {
            match evt {
                CanvasEvent::MarkerSelected {
                    node_id, marker_id, ..
                } => {
                    let simultaneous = twin_doc.as_ref().is_some_and(|doc| {
                        doc.nodes
                            .iter()
                            .find(|n| n.id == *node_id)
                            .is_some_and(|n| {
                                resolve_marker_config(n, &doc.scene_settings.world_origin)
                                    .simultaneous_select
                            })
                    });
                    let list = self.selected_markers.entry(node_id.clone()).or_default();
                    if !simultaneous {
                        list.retain(|k| k == marker_id);
                    }
                    if !list.contains(marker_id) {
                        list.push(marker_id.clone());
                    }
                }
                CanvasEvent::MarkerDeselected {
                    node_id, marker_id, ..
                } => {
                    let should_remove = if let Some(list) = self.selected_markers.get_mut(node_id) {
                        list.retain(|k| k != marker_id);
                        list.is_empty()
                    } else {
                        false
                    };
                    if should_remove {
                        self.selected_markers.remove(node_id);
                    }
                }
                _ => {}
            }
        }
    }

    /// Imperatively selects a 3D marker item across `selected_markers` and emits `DTEV`
    /// `MarkerDeselected` / `MarkerSelected` events (`F16`).
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or the marker cannot be resolved.
    pub fn select_marker(&mut self, slot_id: &str, marker_id: &str) -> Result<(), String> {
        let target = self.resolve_marker_target(slot_id, marker_id)?;
        let layer_id = target.embedded_layer_id.clone().unwrap_or_default();

        let mut deselected = Vec::new();
        let mut already_selected = false;
        {
            let entry = self
                .selected_markers
                .entry(target.node_id.clone())
                .or_default();
            if target.simultaneous_select {
                already_selected = entry.iter().any(|k| k == &target.item_key);
            } else {
                entry.retain(|k| {
                    if k == &target.item_key {
                        already_selected = true;
                        true
                    } else {
                        deselected.push(k.clone());
                        false
                    }
                });
            }
            if !already_selected {
                entry.push(target.item_key.clone());
            }
        }

        if !deselected.is_empty() || !already_selected {
            self.selected_markers_revision = self.selected_markers_revision.wrapping_add(1);
        }

        for old_key in deselected {
            self.outgoing_events.push(CanvasEvent::MarkerDeselected {
                layer_id: layer_id.clone(),
                node_id: target.node_id.clone(),
                marker_id: old_key.clone(),
                marker_key: Some(old_key),
            });
        }
        if !already_selected {
            self.outgoing_events.push(CanvasEvent::MarkerSelected {
                layer_id: layer_id.clone(),
                node_id: target.node_id.clone(),
                marker_id: target.item_key.clone(),
                marker_key: Some(target.item_key.clone()),
                marker_state: (!target.state_id.is_empty()).then_some(target.state_id),
            });
        }

        if target.embedded_layer_id.is_some() {
            self.embedded.selected_node_id = Some(target.node_id.clone());
            self.embedded.selected_node_ids = vec![target.node_id];
        } else {
            self.scene_selected_node_id = Some(target.node_id.clone());
            self.scene_selected_node_ids = vec![target.node_id];
        }
        self.dirty_draw = true;
        Ok(())
    }

    /// Imperatively sets active runtime-selected 3D node IDs in-place without rebuilding the scene.
    /// Used by 3D map legend filtering, auto region tour, and 2D-chart -> 3D-map reverse linkage.
    pub fn set_selected_3d_nodes(&mut self, slot_id: &str, node_ids: &[String]) {
        let cleaned: Vec<String> = node_ids
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        let trimmed_slot = slot_id.trim();
        if !trimmed_slot.is_empty() {
            self.embedded.active_layer_id = Some(trimmed_slot.to_owned());
            self.embedded.selected_node_id = cleaned.last().cloned();
            self.embedded.selected_node_ids = cleaned;
        } else {
            self.scene_selected_node_id = cleaned.last().cloned();
            self.scene_selected_node_ids = cleaned;
        }
        self.dirty_draw = true;
    }

    /// Imperatively deselects one marker item (or all marker items on a valid `slot_id` when
    /// `marker_id` is empty), updating `selected_markers` and emitting `DTEV` `MarkerDeselected` (`F16`).
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active, `slot_id` is unknown, or a non-empty `marker_id`
    /// cannot be resolved.
    pub fn deselect_marker(&mut self, slot_id: &str, marker_id: &str) -> Result<(), String> {
        let (embedded_layer_id, scoped_node_id) = self.resolve_marker_scope(slot_id)?;
        let layer_id = embedded_layer_id.unwrap_or_default();
        let marker_trimmed = marker_id.trim();

        if marker_trimmed.is_empty() {
            let mut changed = false;
            if let Some(scoped_node) = scoped_node_id {
                if let Some(removed) = self.selected_markers.remove(&scoped_node) {
                    changed = !removed.is_empty();
                    for key in removed {
                        self.outgoing_events.push(CanvasEvent::MarkerDeselected {
                            layer_id: layer_id.clone(),
                            node_id: scoped_node.clone(),
                            marker_id: key.clone(),
                            marker_key: Some(key),
                        });
                    }
                }
            } else {
                let drained: Vec<(String, Vec<String>)> = self.selected_markers.drain().collect();
                for (node_id, keys) in drained {
                    if !keys.is_empty() {
                        changed = true;
                    }
                    for key in keys {
                        self.outgoing_events.push(CanvasEvent::MarkerDeselected {
                            layer_id: layer_id.clone(),
                            node_id: node_id.clone(),
                            marker_id: key.clone(),
                            marker_key: Some(key),
                        });
                    }
                }
            }
            if changed {
                self.selected_markers_revision = self.selected_markers_revision.wrapping_add(1);
            }
            self.dirty_draw = true;
            return Ok(());
        }

        let target = self.resolve_marker_target(slot_id, marker_trimmed)?;
        let mut removed = false;
        let mut should_remove_entry = false;
        if let Some(list) = self.selected_markers.get_mut(&target.node_id) {
            let before = list.len();
            list.retain(|k| k != &target.item_key);
            removed = list.len() != before;
            should_remove_entry = list.is_empty();
        }
        if should_remove_entry {
            self.selected_markers.remove(&target.node_id);
        }
        if removed {
            self.selected_markers_revision = self.selected_markers_revision.wrapping_add(1);
            self.outgoing_events.push(CanvasEvent::MarkerDeselected {
                layer_id,
                node_id: target.node_id,
                marker_id: target.item_key.clone(),
                marker_key: Some(target.item_key),
            });
        }
        self.dirty_draw = true;
        Ok(())
    }

    /// Smoothly flies the active camera to focus on the specified 3D marker or scene node (`F16` / `切换到物体视角`).
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or neither a marker nor a scene node matches `marker_id`.
    pub fn focus_marker_view(
        &mut self,
        slot_id: &str,
        marker_id: &str,
        duration_sec: f32,
    ) -> Result<(), String> {
        enum FocusTargetKind {
            Marker,
            Node {
                max_extent: f32,
                is_map3d: bool,
                has_bounds: bool,
            },
        }

        let (embedded_layer_id, world_pos, target_key, focus_kind) =
            match self.resolve_marker_target(slot_id, marker_id) {
                Ok(target) => (
                    target.embedded_layer_id,
                    target.world_pos,
                    target.item_key,
                    FocusTargetKind::Marker,
                ),
                Err(marker_err) => {
                    let trimmed_id = marker_id.trim();
                    if trimmed_id.is_empty() {
                        return Err(marker_err);
                    }
                    let trimmed_slot = slot_id.trim();
                    let embedded_layer_id = if trimmed_slot.is_empty() {
                        self.resolve_target_board_id("")?
                    } else if let Ok(id) = self.resolve_target_board_id(trimmed_slot) {
                        id
                    } else {
                        self.resolve_target_board_id("")?
                    };
                    let board = match embedded_layer_id.as_deref() {
                        Some(id) => self
                            .find_embedded_board(id)
                            .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
                        None => &self.doc.active_board,
                    };
                    let twin_doc = board
                        .twin_scene_doc
                        .as_ref()
                        .ok_or_else(|| marker_err.clone())?;
                    let node = twin_doc
                        .nodes
                        .iter()
                        .filter(|n| {
                            !n.id.starts_with("__cam_meta_")
                                && n.id != "__scene_meta__"
                                && n.id != "__sky_meta__"
                                && !matches!(
                                    n.extra_props.get("kitPieceType"),
                                    Some(TwinPropValue::Str(k)) if k == "walk-patrol"
                                )
                        })
                        .find(|n| {
                            n.id == trimmed_id
                                || n.name == trimmed_id
                                || matches!(
                                    n.extra_props.get("sourceLayerId"),
                                    Some(TwinPropValue::Str(s)) if s == trimmed_id
                                )
                        })
                        .ok_or(marker_err)?;
                    let is_map3d = Self::is_node_within_map3d(twin_doc, node);
                    let (world_pos, max_extent, has_bounds) = if let Some((bmin, bmax)) =
                        self.resolve_node_subtree_world_bounds(twin_doc, &node.id)
                    {
                        let center = (bmin + bmax) * 0.5;
                        let span = bmax - bmin;
                        let diag = span.length().max(0.8);
                        (center, diag, true)
                    } else {
                        let anchor = resolve_node_world_anchor(node, twin_doc);
                        let extent = node.scale[0]
                            .abs()
                            .max(node.scale[1].abs())
                            .max(node.scale[2].abs())
                            .max(1.0);
                        (anchor, extent, false)
                    };
                    (
                        embedded_layer_id,
                        world_pos,
                        node.id.clone(),
                        FocusTargetKind::Node {
                            max_extent,
                            is_map3d,
                            has_bounds,
                        },
                    )
                }
            };
        let active_override = self.active_camera_id.clone();
        let (resolved_cam_id, cam_clone, current_pose) = {
            let board = match embedded_layer_id.as_deref() {
                Some(id) => self
                    .find_embedded_board(id)
                    .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
                None => &self.doc.active_board,
            };
            let cam_opt =
                resolve_active_camera(board.twin_scene_doc.as_ref(), active_override.as_deref())
                    .cloned();
            let cam_id = cam_opt
                .as_ref()
                .map(|c| c.id.clone())
                .unwrap_or_else(|| "default".to_owned());
            (cam_id, cam_opt, board.camera)
        };

        let cur_pos = Vec3::from_array(current_pose.position);
        let cur_tgt = Vec3::from_array(current_pose.target);
        let offset = cur_pos - cur_tgt;
        let cur_dist = offset.length();
        let base_dir = offset.normalize_or(Vec3::new(0.62, 0.48, 0.72).normalize());
        let base_dist = if cur_dist.is_finite() && cur_dist > 0.1 {
            cur_dist.clamp(8.0, 45.0)
        } else {
            18.0
        };
        let min_r = cam_clone
            .as_ref()
            .map_or(1.5, |c| c.limits.min_radius.max(0.5));
        let max_r = cam_clone
            .as_ref()
            .map_or(500.0, |c| c.limits.max_radius.max(min_r));
        let (dir, focus_dist) = match focus_kind {
            FocusTargetKind::Marker => (base_dir, base_dist),
            FocusTargetKind::Node {
                max_extent,
                is_map3d,
                has_bounds,
            } => {
                if is_map3d {
                    let map_dir = Vec3::new(0.0, 0.74, 0.68).normalize();
                    let map_dist = (max_extent * 1.05).max(2.6).clamp(min_r, max_r);
                    (map_dir, map_dist)
                } else if has_bounds {
                    let safe_dir = if base_dir.y < 0.25 || base_dir.y > 0.96 {
                        let horiz = Vec3::new(base_dir.x, 0.0, base_dir.z).normalize_or(Vec3::Z);
                        (horiz * 0.72 + Vec3::Y * 0.69).normalize()
                    } else {
                        base_dir
                    };
                    let node_dist = (max_extent * 1.65).max(3.2).clamp(min_r, max_r);
                    (safe_dir, node_dist)
                } else {
                    (
                        base_dir,
                        (max_extent * 3.0).max(base_dist).clamp(6.0, 200.0),
                    )
                }
            }
        };
        let next_pos = world_pos + dir * focus_dist;
        let dur = if duration_sec.is_finite() && duration_sec >= 0.0 {
            duration_sec
        } else {
            0.6
        };
        let preset = TwinCameraPresetView {
            id: match focus_kind {
                FocusTargetKind::Marker => format!("focus-marker:{target_key}"),
                FocusTargetKind::Node { .. } => format!("focus-node:{target_key}"),
            },
            name: target_key,
            position: next_pos.into(),
            target: world_pos.into(),
            fov: cam_clone.as_ref().map(|c| c.fov),
            rotation_deg: None,
            duration_sec: dur,
        };

        let solver_events = if let Some(layer_id) = embedded_layer_id.as_ref() {
            let solver = self
                .embedded_solvers
                .entry(layer_id.clone())
                .or_insert_with(|| CameraSolverState::new(current_pose));
            solver.pose = current_pose;
            let evs = solver.start_fly_to(
                resolved_cam_id,
                &preset,
                Some(layer_id.clone()),
                Some(dur),
                cam_clone.as_ref(),
            );
            let next_pose = solver.pose;
            if let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
                board_mut.camera = next_pose;
            }
            self.sync_legacy_fly_to_from_embedded(layer_id);
            evs
        } else {
            self.camera_solver.pose = current_pose;
            let evs = self.camera_solver.start_fly_to(
                resolved_cam_id,
                &preset,
                None,
                Some(dur),
                cam_clone.as_ref(),
            );
            self.doc.active_board.camera = self.camera_solver.pose;
            self.sync_legacy_fly_to_from_solver();
            evs
        };

        if !solver_events.is_empty() {
            self.scene_revision = self.scene_revision.wrapping_add(1);
        }
        self.dirty_draw = true;
        self.push_solver_events(solver_events);
        Ok(())
    }

    /// Smoothly flies the active camera to frame the active `CarouselAnimation` target group (`F14.5`).
    ///
    /// Computes the world-space centroid and extent across `target_node_ids` from
    /// `self.node_world_bounds` (falling back to scene node positions if bounds are not yet
    /// populated) and dispatches `camera_solver.start_fly_to(...)` on the active standalone or
    /// embedded 3D camera solver.
    pub fn apply_carousel_focus(&mut self, target_node_ids: &[String], duration_sec: f32) -> bool {
        self.apply_carousel_focus_inner(target_node_ids, duration_sec, None, 0, &[])
    }

    /// Dispatches a [`crate::fx::CarouselFocusRequest`], preferring explicit per-group preset views
    /// when configured and honoring `select_camera_id` if provided.
    pub fn apply_carousel_focus_request(&mut self, req: &crate::fx::CarouselFocusRequest) -> bool {
        self.apply_carousel_focus_inner(
            &req.target_node_ids,
            req.duration_sec,
            req.select_camera_id.as_deref(),
            req.perspective_kind,
            &req.perspective_values,
        )
    }

    fn apply_carousel_focus_inner(
        &mut self,
        target_node_ids: &[String],
        duration_sec: f32,
        select_camera_id: Option<&str>,
        perspective_kind: u8,
        perspective_values: &[f32],
    ) -> bool {
        if target_node_ids.is_empty() {
            return false;
        }
        let Ok(embedded_layer_id) = self.resolve_target_board_id("") else {
            return false;
        };

        let explicit_pose = (perspective_kind > 0
            && perspective_values.len() >= 6
            && perspective_values[..6].iter().all(|v| v.is_finite()))
        .then(|| {
            (
                [
                    perspective_values[0],
                    perspective_values[1],
                    perspective_values[2],
                ],
                [
                    perspective_values[3],
                    perspective_values[4],
                    perspective_values[5],
                ],
                perspective_values.get(6).copied().filter(|v| v.is_finite()),
            )
        });

        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);
        if explicit_pose.is_none() {
            for id in target_node_ids {
                if let Some(b) = self.node_world_bounds.get(id)
                    && b.center.into_iter().chain(b.size).all(f32::is_finite)
                {
                    let c = Vec3::from_array(b.center);
                    let h = Vec3::from_array(b.size).abs() * 0.5;
                    min_p = min_p.min(c - h);
                    max_p = max_p.max(c + h);
                }
            }
        }

        let active_override = select_camera_id
            .filter(|id| !id.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| self.active_camera_id.clone());
        let (resolved_cam_id, cam_clone, current_pose) = {
            let board = match embedded_layer_id.as_deref() {
                Some(id) => {
                    let Some(b) = self.find_embedded_board(id) else {
                        return false;
                    };
                    b
                }
                None => &self.doc.active_board,
            };
            if explicit_pose.is_none()
                && !min_p.x.is_finite()
                && let Some(twin_doc) = board.twin_scene_doc.as_ref()
            {
                for id in target_node_ids {
                    if let Some(node) = twin_doc.nodes.iter().find(|n| &n.id == id) {
                        let c = resolve_node_world_anchor(node, twin_doc);
                        let sz = Vec3::from_array(Self::v2_node_aabb_size(node));
                        if c.is_finite() && sz.is_finite() {
                            let h = sz.abs() * 0.5;
                            min_p = min_p.min(c - h);
                            max_p = max_p.max(c + h);
                        }
                    }
                }
            }
            let cam_opt =
                resolve_active_camera(board.twin_scene_doc.as_ref(), active_override.as_deref())
                    .cloned();
            let cam_id = cam_opt
                .as_ref()
                .map(|c| c.id.clone())
                .unwrap_or_else(|| "default".to_owned());
            (cam_id, cam_opt, board.camera)
        };

        let dur = if duration_sec.is_finite() && duration_sec >= 0.0 {
            duration_sec.clamp(0.0, 10.0)
        } else {
            0.5
        };

        let (next_pos_arr, target_arr, preset_fov) =
            if let Some((pos, tgt, fov_opt)) = explicit_pose {
                (
                    pos,
                    tgt,
                    fov_opt.or_else(|| cam_clone.as_ref().map(|c| c.fov)),
                )
            } else {
                if !min_p.x.is_finite() || !max_p.x.is_finite() {
                    return false;
                }
                let center = (min_p + max_p) * 0.5;
                let radius = ((max_p - min_p).length() * 0.5).max(0.8);
                let focus_dist = (radius * 2.8).clamp(4.0, 120.0);
                let cur_pos = Vec3::from_array(current_pose.position);
                let cur_tgt = Vec3::from_array(current_pose.target);
                let dir = (cur_pos - cur_tgt).normalize_or(Vec3::new(0.62, 0.48, 0.72).normalize());
                let next_pos = center + dir * focus_dist;
                (
                    next_pos.into(),
                    center.into(),
                    cam_clone.as_ref().map(|c| c.fov),
                )
            };

        let preset = TwinCameraPresetView {
            id: format!(
                "carousel-focus:{}",
                target_node_ids.first().map_or("group", String::as_str)
            ),
            name: target_node_ids.join(","),
            position: next_pos_arr,
            target: target_arr,
            fov: preset_fov,
            rotation_deg: None,
            duration_sec: dur,
        };

        let solver_events = if let Some(layer_id) = embedded_layer_id.as_ref() {
            let solver = self
                .embedded_solvers
                .entry(layer_id.clone())
                .or_insert_with(|| CameraSolverState::new(current_pose));
            solver.pose = current_pose;
            let evs = solver.start_fly_to(
                resolved_cam_id,
                &preset,
                Some(layer_id.clone()),
                Some(dur),
                cam_clone.as_ref(),
            );
            let next_pose = solver.pose;
            if let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
                board_mut.camera = next_pose;
            }
            self.sync_legacy_fly_to_from_embedded(layer_id);
            evs
        } else {
            self.camera_solver.pose = current_pose;
            let evs = self.camera_solver.start_fly_to(
                resolved_cam_id,
                &preset,
                None,
                Some(dur),
                cam_clone.as_ref(),
            );
            self.doc.active_board.camera = self.camera_solver.pose;
            self.sync_legacy_fly_to_from_solver();
            evs
        };

        if !solver_events.is_empty() {
            self.scene_revision = self.scene_revision.wrapping_add(1);
        }
        self.dirty_draw = true;
        self.push_solver_events(solver_events);
        true
    }

    /// Switches the active state of a 3D node, container group, prefix wildcard (`door-*`),
    /// or marker item (`node_id` or `"node_id::item_key"`) (`F16`).
    /// Supports `"toggle:<state>"` semantics and zero-rebuild 60fps transform transitions
    /// when matched `TransformGroup` nodes configure `stateTransitionSec > 0`.
    ///
    /// # Errors
    /// Returns an error if no 3D scene is active or `node_id` is not found.
    pub fn switch_node_state(
        &mut self,
        slot_id: &str,
        node_id: &str,
        state_name: &str,
    ) -> Result<(), String> {
        let embedded_layer_id = self.resolve_target_board_id(slot_id)?;
        let (base_node_id, item_key_filter) = match node_id.split_once("::") {
            Some((n, k)) => (n.trim(), Some(k.trim())),
            None => (node_id.trim(), None),
        };
        if base_node_id.is_empty() {
            return Err("节点 ID 不能为空".to_owned());
        }
        let state_trimmed = state_name.trim();
        let toggle_target = state_trimmed
            .strip_prefix("toggle:")
            .or_else(|| state_trimmed.strip_prefix("TOGGLE:"))
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let slot_key = embedded_layer_id.clone().unwrap_or_default();

        type TwinTransformTargetsBatch =
            Vec<(String, String, crate::registry::NodeTransformTarget, f32)>;
        let twin_result: Option<(TwinTransformTargetsBatch, bool)> = {
            let board = match embedded_layer_id.as_deref() {
                Some(id) => self
                    .find_embedded_board_mut(id)
                    .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
                None => &mut self.doc.active_board,
            };

            let read_vec3_prop =
                |props: &BTreeMap<String, TwinPropValue>, key: &str| -> Option<[f32; 3]> {
                    match props.get(key) {
                        Some(TwinPropValue::Vec3(v)) if v.iter().all(|c| c.is_finite()) => Some(*v),
                        Some(TwinPropValue::FloatList(v))
                            if v.len() >= 3 && v[..3].iter().all(|c| c.is_finite()) =>
                        {
                            Some([v[0] as f32, v[1] as f32, v[2] as f32])
                        }
                        _ => None,
                    }
                };
            let read_f32_prop = |props: &BTreeMap<String, TwinPropValue>, keys: &[&str]| -> f32 {
                for key in keys {
                    match props.get(*key) {
                        Some(TwinPropValue::Float(v)) if v.is_finite() => return *v as f32,
                        Some(TwinPropValue::Int(v)) => return *v as f32,
                        _ => {}
                    }
                }
                0.0
            };
            let node_has_state_config = |node: &TwinSceneNode, state_key: Option<&str>| -> bool {
                if read_f32_prop(
                    &node.extra_props,
                    &["stateTransitionSec", "state-transition-sec"],
                ) > 0.0
                    || node.extra_props.contains_key("__base:position")
                    || node.extra_props.contains_key("__base:rotationDeg")
                    || node.extra_props.contains_key("__base:scale")
                {
                    return true;
                }
                if let Some(sk) = state_key {
                    let prefix = format!("state:{sk}:");
                    if node.extra_props.keys().any(|k| k.starts_with(&prefix)) {
                        return true;
                    }
                }
                node.extra_props.keys().any(|k| k.starts_with("state:"))
            };

            if let Some(twin_doc) = board.twin_scene_doc.as_mut() {
                let hint_key = toggle_target.or_else(|| {
                    (!state_trimmed.eq_ignore_ascii_case("default") && state_trimmed != "默认状态")
                        .then_some(state_trimmed)
                });
                let matched_indices: Vec<usize> = if base_node_id.ends_with('*')
                    && base_node_id.len() > 1
                {
                    let prefix = &base_node_id[..base_node_id.len() - 1];
                    twin_doc
                        .nodes
                        .iter()
                        .enumerate()
                        .filter(|(_, n)| {
                            n.id.starts_with(prefix) && node_has_state_config(n, hint_key)
                        })
                        .map(|(idx, _)| idx)
                        .collect()
                } else if let Some(idx) = twin_doc.nodes.iter().position(|n| n.id == base_node_id) {
                    let target_node = &twin_doc.nodes[idx];
                    if target_node.kind == TwinNodeKind::TransformGroup
                        && !node_has_state_config(target_node, hint_key)
                    {
                        let child_indices: Vec<usize> = twin_doc
                            .nodes
                            .iter()
                            .enumerate()
                            .filter(|(_, c)| {
                                c.parent_id.as_deref() == Some(base_node_id)
                                    && node_has_state_config(c, hint_key)
                            })
                            .map(|(cidx, _)| cidx)
                            .collect();
                        if child_indices.is_empty() {
                            vec![idx]
                        } else {
                            child_indices
                        }
                    } else {
                        vec![idx]
                    }
                } else {
                    Vec::new()
                };

                if !matched_indices.is_empty() {
                    let effective_state = if let Some(t_state) = toggle_target {
                        let open_count = matched_indices
                            .iter()
                            .filter(|&&idx| {
                                matches!(
                                    twin_doc.nodes[idx].extra_props.get("activeState"),
                                    Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case(t_state)
                                )
                            })
                            .count();
                        if open_count * 2 >= matched_indices.len() {
                            "default"
                        } else {
                            t_state
                        }
                    } else {
                        state_trimmed
                    };
                    let is_default = effective_state.eq_ignore_ascii_case("default")
                        || effective_state == "默认状态";
                    let active_state_val = if is_default {
                        "default"
                    } else {
                        effective_state
                    };

                    let mut applied = Vec::with_capacity(matched_indices.len());
                    let mut all_transform_only_tween = true;

                    for &idx in &matched_indices {
                        let node = &mut twin_doc.nodes[idx];
                        let prev_visible = node.visible;
                        let prev_opacity = node.opacity;
                        let prev_material_id = node.material_id.clone();
                        let prev_night_only = node.night_only;
                        let prev_highlight_color = node.highlight_color.clone();
                        let prev_color = node.extra_props.get("color").cloned();
                        let is_marker =
                            matches!(node.payload, Some(TwinNodePayload::Marker { .. }));

                        if !node.extra_props.contains_key("__base:visible") {
                            node.extra_props.insert(
                                "__base:visible".to_owned(),
                                TwinPropValue::Bool(node.visible),
                            );
                        }
                        if !node.extra_props.contains_key("__base:opacity") {
                            node.extra_props.insert(
                                "__base:opacity".to_owned(),
                                TwinPropValue::Float(f64::from(node.opacity)),
                            );
                        }
                        if !node.extra_props.contains_key("__base:materialId") {
                            node.extra_props.insert(
                                "__base:materialId".to_owned(),
                                TwinPropValue::Str(node.material_id.clone().unwrap_or_default()),
                            );
                        }
                        if !node.extra_props.contains_key("__base:color") {
                            let base_color_str = match node.extra_props.get("color") {
                                Some(TwinPropValue::Str(s)) => s.clone(),
                                _ => String::new(),
                            };
                            node.extra_props.insert(
                                "__base:color".to_owned(),
                                TwinPropValue::Str(base_color_str),
                            );
                        }
                        if !node.extra_props.contains_key("__base:position") {
                            node.extra_props.insert(
                                "__base:position".to_owned(),
                                TwinPropValue::Vec3(node.position),
                            );
                        }
                        if !node.extra_props.contains_key("__base:rotationDeg") {
                            node.extra_props.insert(
                                "__base:rotationDeg".to_owned(),
                                TwinPropValue::Vec3(node.rotation_deg),
                            );
                        }
                        if !node.extra_props.contains_key("__base:scale") {
                            node.extra_props
                                .insert("__base:scale".to_owned(), TwinPropValue::Vec3(node.scale));
                        }
                        if !node.extra_props.contains_key("__base:nightOnly") {
                            node.extra_props.insert(
                                "__base:nightOnly".to_owned(),
                                TwinPropValue::Bool(node.night_only),
                            );
                        }
                        if !node.extra_props.contains_key("__base:highlightColor") {
                            node.extra_props.insert(
                                "__base:highlightColor".to_owned(),
                                TwinPropValue::Str(
                                    node.highlight_color.clone().unwrap_or_default(),
                                ),
                            );
                        }

                        if let Some(TwinPropValue::Bool(v)) = node.extra_props.get("__base:visible")
                        {
                            node.visible = *v;
                        }
                        if let Some(TwinPropValue::Float(op)) =
                            node.extra_props.get("__base:opacity")
                        {
                            node.opacity = (*op as f32).clamp(0.0, 1.0);
                        }
                        if let Some(TwinPropValue::Str(mid)) =
                            node.extra_props.get("__base:materialId")
                        {
                            node.material_id = (!mid.is_empty()).then(|| mid.clone());
                        }
                        if let Some(base_pos) = read_vec3_prop(&node.extra_props, "__base:position")
                        {
                            node.position = base_pos;
                        }
                        if let Some(base_rot) =
                            read_vec3_prop(&node.extra_props, "__base:rotationDeg")
                        {
                            node.rotation_deg = base_rot;
                        }
                        if let Some(base_scl) = read_vec3_prop(&node.extra_props, "__base:scale") {
                            node.scale = base_scl;
                        }
                        if let Some(TwinPropValue::Bool(no)) =
                            node.extra_props.get("__base:nightOnly")
                        {
                            node.night_only = *no;
                        }
                        if let Some(TwinPropValue::Str(hc)) =
                            node.extra_props.get("__base:highlightColor")
                        {
                            node.highlight_color = (!hc.is_empty()).then(|| hc.clone());
                        }
                        match node.extra_props.get("__base:color").cloned() {
                            Some(TwinPropValue::Str(base_hex)) if !base_hex.is_empty() => {
                                node.extra_props
                                    .insert("color".to_owned(), TwinPropValue::Str(base_hex));
                            }
                            _ => {
                                node.extra_props.remove("color");
                            }
                        }

                        if let Some(TwinNodePayload::Marker { items, .. }) = node.payload.as_mut() {
                            for item in items.iter_mut() {
                                if item_key_filter.is_none_or(|k| k == item.key) {
                                    item.state_id = active_state_val.to_owned();
                                }
                            }
                        }
                        node.extra_props.insert(
                            "activeState".to_owned(),
                            TwinPropValue::Str(active_state_val.to_owned()),
                        );
                        node.extra_props.insert(
                            "style-state".to_owned(),
                            TwinPropValue::Str(active_state_val.to_owned()),
                        );

                        if !is_default {
                            let vis_key = format!("state:{effective_state}:visible");
                            if let Some(TwinPropValue::Bool(v)) = node.extra_props.get(&vis_key) {
                                node.visible = *v;
                            } else if effective_state.eq_ignore_ascii_case("hidden") {
                                node.visible = false;
                            } else if effective_state.eq_ignore_ascii_case("visible") {
                                node.visible = true;
                            }

                            let mat_key = format!("state:{effective_state}:materialId");
                            let mat_key_snake = format!("state:{effective_state}:material_id");
                            if let Some(TwinPropValue::Str(mat_id)) = node
                                .extra_props
                                .get(&mat_key)
                                .or_else(|| node.extra_props.get(&mat_key_snake))
                            {
                                node.material_id = (!mat_id.is_empty()).then(|| mat_id.clone());
                            }

                            let color_key = format!("state:{effective_state}:color");
                            if let Some(TwinPropValue::Str(hex)) = node.extra_props.get(&color_key)
                            {
                                node.extra_props
                                    .insert("color".to_owned(), TwinPropValue::Str(hex.clone()));
                            }

                            let opacity_key = format!("state:{effective_state}:opacity");
                            match node.extra_props.get(&opacity_key) {
                                Some(TwinPropValue::Float(op)) => {
                                    node.opacity = (*op as f32).clamp(0.0, 1.0);
                                    node.extra_props
                                        .insert("opacity".to_owned(), TwinPropValue::Float(*op));
                                }
                                Some(TwinPropValue::Int(op)) => {
                                    node.opacity = (*op as f32).clamp(0.0, 1.0);
                                    node.extra_props.insert(
                                        "opacity".to_owned(),
                                        TwinPropValue::Float(*op as f64),
                                    );
                                }
                                _ => {}
                            }

                            let pos_key = format!("state:{effective_state}:position");
                            if let Some(st_pos) = read_vec3_prop(&node.extra_props, &pos_key) {
                                node.position = st_pos;
                            }
                            let rot_key = format!("state:{effective_state}:rotationDeg");
                            if let Some(st_rot) = read_vec3_prop(&node.extra_props, &rot_key) {
                                node.rotation_deg = st_rot;
                            }
                            let scl_key = format!("state:{effective_state}:scale");
                            if let Some(st_scl) = read_vec3_prop(&node.extra_props, &scl_key) {
                                node.scale = st_scl;
                            }
                            let night_key = format!("state:{effective_state}:nightOnly");
                            if let Some(TwinPropValue::Bool(no)) = node.extra_props.get(&night_key)
                            {
                                node.night_only = *no;
                            }
                            let hl_key = format!("state:{effective_state}:highlightColor");
                            if let Some(TwinPropValue::Str(hc)) = node.extra_props.get(&hl_key) {
                                node.highlight_color = (!hc.is_empty()).then(|| hc.clone());
                                node.extra_props.insert(
                                    "highlight-color".to_owned(),
                                    TwinPropValue::Str(hc.clone()),
                                );
                            }
                        }

                        let non_transform_changed = is_marker
                            || node.visible != prev_visible
                            || (node.opacity - prev_opacity).abs() > 1e-5
                            || node.material_id != prev_material_id
                            || node.night_only != prev_night_only
                            || node.highlight_color != prev_highlight_color
                            || node.extra_props.get("color") != prev_color.as_ref();
                        let transition_sec = read_f32_prop(
                            &node.extra_props,
                            &["stateTransitionSec", "state-transition-sec"],
                        );
                        all_transform_only_tween &= node.kind == TwinNodeKind::TransformGroup
                            && transition_sec > 0.0
                            && !non_transform_changed;

                        let rot = Quat::from_euler(
                            EulerRot::YXZ,
                            node.rotation_deg[1].to_radians(),
                            node.rotation_deg[0].to_radians(),
                            node.rotation_deg[2].to_radians(),
                        );
                        let target = crate::registry::NodeTransformTarget {
                            translation: Vec3::from_array(node.position),
                            rotation: rot,
                            scale: Vec3::from_array(node.scale),
                            duration_sec: transition_sec.max(0.05),
                        };
                        applied.push((
                            node.id.clone(),
                            active_state_val.to_owned(),
                            target,
                            transition_sec,
                        ));
                    }

                    Some((applied, all_transform_only_tween))
                } else {
                    None
                }
            } else {
                None
            }
        };

        if let Some((applied, all_transform_only_tween)) = twin_result {
            let mut max_duration_sec: f32 = 0.0;
            for (nid, resolved_state, target, transition_sec) in applied {
                if resolved_state == "default" {
                    self.runtime_node_states
                        .remove(&StrPairRef(&slot_key, &nid));
                } else {
                    match self
                        .runtime_node_states
                        .entry_ref(&StrPairRef(&slot_key, &nid))
                    {
                        EntryRef::Occupied(mut occ) => {
                            occ.insert(resolved_state);
                        }
                        EntryRef::Vacant(vac) => {
                            vac.insert(resolved_state);
                        }
                    }
                }
                if all_transform_only_tween {
                    max_duration_sec = max_duration_sec.max(transition_sec);
                    self.live_transform_targets.insert(nid, target);
                } else {
                    self.live_transform_targets.remove(&nid);
                }
            }
            if all_transform_only_tween {
                self.tween_active_until_ms = self
                    .tween_active_until_ms
                    .max(self.last_tick_ms + f64::from(max_duration_sec) * 1000.0 + 180.0);
            } else {
                self.scene_revision = self.scene_revision.wrapping_add(1);
            }
            self.dirty_draw = true;
            return Ok(());
        }

        let board = match embedded_layer_id.as_deref() {
            Some(id) => self
                .find_embedded_board_mut(id)
                .ok_or_else(|| "当前不存在活跃的 3D 场景".to_owned())?,
            None => &mut self.doc.active_board,
        };

        if let Some(layer) = board.layers.iter_mut().find(|l| l.id == base_node_id) {
            let ext = layer
                .node_ext
                .get_or_insert_with(|| Box::new(TwinNodeExt::default()));
            if !ext.extra_props.contains_key("__base:color") {
                ext.extra_props
                    .insert("__base:color".to_owned(), TwinPropValue::Vec3(layer.color));
            }
            if !ext.extra_props.contains_key("__base:opacity") {
                ext.extra_props.insert(
                    "__base:opacity".to_owned(),
                    TwinPropValue::Float(f64::from(layer.style.opacity)),
                );
            }
            if !ext.extra_props.contains_key("__base:hidden") {
                ext.extra_props.insert(
                    "__base:hidden".to_owned(),
                    TwinPropValue::Bool(layer.hidden),
                );
            }
            if !ext.extra_props.contains_key("__base:materialId") {
                ext.extra_props.insert(
                    "__base:materialId".to_owned(),
                    TwinPropValue::Str(ext.material_id.clone().unwrap_or_default()),
                );
            }

            if let Some(TwinPropValue::Vec3(c)) = ext.extra_props.get("__base:color") {
                layer.color = *c;
            }
            if let Some(TwinPropValue::Float(op)) = ext.extra_props.get("__base:opacity") {
                layer.style.opacity = (*op as f32).clamp(0.0, 1.0);
            }
            if let Some(TwinPropValue::Bool(h)) = ext.extra_props.get("__base:hidden") {
                layer.hidden = *h;
            }
            if let Some(TwinPropValue::Str(mid)) = ext.extra_props.get("__base:materialId") {
                ext.material_id = (!mid.is_empty()).then(|| mid.clone());
            }

            let is_default =
                state_trimmed.eq_ignore_ascii_case("default") || state_trimmed == "默认状态";
            let active_state_val = if is_default { "default" } else { state_trimmed };
            ext.extra_props.insert(
                "activeState".to_owned(),
                TwinPropValue::Str(active_state_val.to_owned()),
            );
            ext.extra_props.insert(
                "style-state".to_owned(),
                TwinPropValue::Str(active_state_val.to_owned()),
            );

            if !is_default {
                let vis_key = format!("state:{state_trimmed}:visible");
                if let Some(TwinPropValue::Bool(v)) = ext.extra_props.get(&vis_key) {
                    layer.hidden = !*v;
                } else if state_trimmed.eq_ignore_ascii_case("hidden") {
                    layer.hidden = true;
                } else if state_trimmed.eq_ignore_ascii_case("visible") {
                    layer.hidden = false;
                }

                let mat_key = format!("state:{state_trimmed}:materialId");
                let mat_key_snake = format!("state:{state_trimmed}:material_id");
                if let Some(TwinPropValue::Str(mat_id)) = ext
                    .extra_props
                    .get(&mat_key)
                    .or_else(|| ext.extra_props.get(&mat_key_snake))
                {
                    ext.material_id = (!mat_id.is_empty()).then(|| mat_id.clone());
                }

                let color_key = format!("state:{state_trimmed}:color");
                if let Some(TwinPropValue::Str(hex)) = ext.extra_props.get(&color_key)
                    && let Some(parsed) = crate::postfx::parse_hex_color(hex)
                {
                    let srgba = parsed.to_srgba();
                    layer.color = [srgba.red, srgba.green, srgba.blue];
                }

                let opacity_key = format!("state:{state_trimmed}:opacity");
                match ext.extra_props.get(&opacity_key) {
                    Some(TwinPropValue::Float(op)) => {
                        layer.style.opacity = (*op as f32).clamp(0.0, 1.0);
                    }
                    Some(TwinPropValue::Int(op)) => {
                        layer.style.opacity = (*op as f32).clamp(0.0, 1.0);
                    }
                    _ => {}
                }
            }

            self.scene_revision = self.scene_revision.wrapping_add(1);
            self.dirty_draw = true;
            return Ok(());
        }

        Err(format!("未找到节点: {node_id}"))
    }

    fn is_default_ground_v2_node(node: &TwinSceneNode) -> bool {
        node.id == "node-ground-default"
            || matches!(
                node.extra_props.get("presetId"),
                Some(TwinPropValue::Str(s)) if s == "3d-ground"
            )
            || matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s == "ground"
            )
    }

    /// Editor-mode 3D ray-pick for v2 nodes (including library model pieces whose runtime
    /// `selectable` flag defaults to `false`, inline library sub-meshes, and v2-only models).
    /// Resolves inline library sub-meshes up to their owning `model-piece-v2` (never to
    /// `model-manager-v2`), skips default ground unless explicitly marked selectable, and
    /// returns `(paired_source_layer_id, resolved_node_id, hit_distance)`.
    fn pick_3d_editor_v2_node(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
    ) -> Option<(Option<String>, String, f32)> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_ref()?;
        let world_origin = &twin_doc.scene_settings.world_origin;
        let node_by_id: HashMap<&str, &TwinSceneNode> = twin_doc
            .nodes
            .iter()
            .filter(|n| !n.id.is_empty())
            .map(|n| (n.id.as_str(), n))
            .collect();
        let parent_ids: HashSet<&str> = twin_doc
            .nodes
            .iter()
            .filter_map(|n| {
                n.parent_id
                    .as_deref()
                    .filter(|pid| !pid.is_empty() && *pid != n.id)
            })
            .collect();

        let mut best: Option<(Option<String>, String, u8, f32)> = None;
        for node in &twin_doc.nodes {
            if Self::is_map3d_mesh_node(node) {
                continue;
            }
            let bounds = self.node_world_bounds.get(&node.id);
            if Self::is_non_visual_pick_helper(
                node,
                bounds.is_some(),
                parent_ids.contains(node.id.as_str()),
            ) {
                continue;
            }
            let is_container = matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if matches!(s.as_str(), "model-manager-v2" | "piece-group")
            );
            if is_container {
                continue;
            }
            if Self::is_default_ground_v2_node(node) && !node.selectable {
                continue;
            }
            // Walk ancestors to verify visibility/unlocked/origin and map inline sub-meshes
            // back to their owning `model-piece-v2` instance (never bubbling up to manager).
            let mut cur = node;
            let mut blocked = false;
            let mut resolved_piece: Option<&TwinSceneNode> = None;
            let mut is_inline_submesh = matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s))
                    if matches!(s.as_str(), "inline-library-mesh" | "inline-primitive-leaf")
            );
            for _ in 0..16 {
                if !cur.visible
                    || !crate::postfx::matches_city_origin(cur, world_origin)
                    || matches!(
                        cur.extra_props.get("locked"),
                        Some(TwinPropValue::Bool(true))
                    )
                {
                    blocked = true;
                    break;
                }
                if matches!(
                    cur.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s == "piece-group"
                ) {
                    is_inline_submesh = true;
                }
                if resolved_piece.is_none()
                    && matches!(
                        cur.extra_props.get("kitPieceType"),
                        Some(TwinPropValue::Str(s)) if s == "model-piece-v2"
                    )
                {
                    resolved_piece = Some(cur);
                }
                let Some(pid) = cur.parent_id.as_deref().filter(|p| *p != cur.id) else {
                    break;
                };
                let Some(parent) = node_by_id.get(pid).copied() else {
                    break;
                };
                cur = parent;
            }
            if blocked {
                continue;
            }
            let target = if is_inline_submesh {
                resolved_piece.unwrap_or(node)
            } else {
                node
            };
            if Self::is_default_ground_v2_node(target) && !target.selectable {
                continue;
            }
            let paired_layer_id = match target.extra_props.get("sourceLayerId") {
                Some(TwinPropValue::Str(sid)) if !sid.is_empty() => self
                    .doc
                    .active_board
                    .layers
                    .iter()
                    .find(|l| l.id == *sid && !l.hidden && !l.locked)
                    .map(|l| l.id.clone()),
                _ => None,
            };
            let (center, size) = bounds
                .filter(|b| {
                    b.center.into_iter().chain(b.size).all(f32::is_finite)
                        && b.size.iter().any(|&v| v > 1e-4)
                })
                .map_or_else(
                    || {
                        let mut anchor = resolve_node_world_anchor(node, twin_doc).to_array();
                        let sz = Self::v2_node_aabb_size(node);
                        if matches!(
                            node.extra_props.get("originAtBase"),
                            Some(TwinPropValue::Bool(true))
                        ) {
                            anchor[1] += sz[1].abs() * 0.5;
                        }
                        (anchor, sz)
                    },
                    |b| (b.center, b.size),
                );
            let tier = Self::pick_priority_tier(target.kind);
            let hit_dist = if node.kind == TwinNodeKind::Terrain
                && let Some(tc) = self.terrain_colliders.iter().find(|c| c.node_id == node.id)
            {
                tc.raycast(ray_origin, ray_dir, false).map(|(_, d)| d)
            } else {
                ray_aabb_intersect(ray_origin, ray_dir, center, size)
            };
            if let Some(dist) = hit_dist
                && best.as_ref().is_none_or(|(_, _, best_tier, d)| {
                    dist + 1e-4 < *d || ((dist - *d).abs() <= 1e-4 && tier < *best_tier)
                })
            {
                best = Some((paired_layer_id, target.id.clone(), tier, dist));
            }
        }
        best.map(|(lid, nid, _, dist)| (lid, nid, dist))
    }

    fn pick_3d_editor_camera_helper(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
    ) -> Option<(String, f32)> {
        let twin_doc = self.doc.active_board.twin_scene_doc.as_ref()?;
        let active_cam_id = resolve_active_camera(
            Some(twin_doc),
            self.active_camera_id
                .as_deref()
                .or(self.camera_solver.active_camera_id.as_deref()),
        )
        .map(|c| c.id.as_str())
        .unwrap_or("");
        let active_eye = Vec3::from_array(self.doc.active_board.camera.position);

        let mut best: Option<(String, f32)> = None;
        for cam in &twin_doc.cameras {
            if cam.id == active_cam_id || cam.kind == TwinCameraKind::Cesium {
                continue;
            }
            let meta = twin_doc
                .nodes
                .iter()
                .find(|n| n.id.strip_prefix("__cam_meta_") == Some(cam.id.as_str()));
            if meta.is_some_and(|m| {
                matches!(
                    m.extra_props.get("cameraHidden"),
                    Some(TwinPropValue::Bool(true))
                ) || matches!(m.extra_props.get("locked"), Some(TwinPropValue::Bool(true)))
            }) {
                continue;
            }

            let (center, size) = if cam.kind == TwinCameraKind::ThirdPerson {
                let raw_pos = meta
                    .and_then(|m| match m.extra_props.get("modelPosition") {
                        Some(TwinPropValue::Vec3(v)) => Some(*v),
                        Some(TwinPropValue::FloatList(v)) if v.len() >= 3 => {
                            Some([v[0] as f32, v[1] as f32, v[2] as f32])
                        }
                        _ => None,
                    })
                    .unwrap_or([0.0, 0.0, 0.0]);
                let col_size = cam.collision.as_ref().map_or([0.9, 1.9, 0.9], |c| {
                    [
                        c.size[0].abs().clamp(0.7, 25.0),
                        c.size[1].abs().clamp(1.2, 25.0),
                        c.size[2].abs().clamp(0.7, 25.0),
                    ]
                });
                (
                    [
                        raw_pos[0],
                        raw_pos[1].max(0.0) + col_size[1] * 0.5,
                        raw_pos[2],
                    ],
                    col_size,
                )
            } else {
                let pose = resolve_editor_camera_world_pose_with_live(
                    cam,
                    &self.doc.active_board,
                    Some(self.camera_solver.live_target_poses()),
                );
                let pos = Vec3::from_array(pose.position);
                let eye_dist = if active_eye.is_finite() {
                    pos.distance(active_eye)
                } else {
                    24.0
                };
                let s = (eye_dist * 0.042).clamp(0.85, 5.2);
                (pose.position, [0.85 * s, 1.05 * s, 1.05 * s])
            };

            if let Some(dist) = ray_aabb_intersect(ray_origin, ray_dir, center, size)
                && dist > 0.05
                && best.as_ref().is_none_or(|(_, d)| dist + 1e-4 < *d)
            {
                best = Some((cam.id.clone(), dist));
            }
        }
        best
    }

    fn pick_3d_layer(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        skip_locked: bool,
    ) -> Option<(usize, f32)> {
        let is_editor = self.doc.mode == RenderMode::Editor;
        let mut best: Option<(usize, f32)> = None;
        for (idx, layer) in self.doc.active_board.layers.iter().enumerate() {
            if layer.hidden || (skip_locked && layer.locked) {
                continue;
            }
            let paired = self.find_paired_twin_node(&layer.id);
            if layer
                .preset_id
                .as_deref()
                .is_some_and(|p| matches!(p, "3d-scene-ao-region" | "3d-ao-region"))
                || paired.is_some_and(|n| {
                    matches!(
                        n.extra_props.get("kitPieceType"),
                        Some(TwinPropValue::Str(s))
                            if matches!(s.as_str(), "ao-region" | "ao-area" | "particle-manager")
                    ) || matches!(
                        n.kind,
                        TwinNodeKind::LayerAnimation
                            | TwinNodeKind::ExplodeAnimation
                            | TwinNodeKind::PathAnimation
                            | TwinNodeKind::CarouselAnimation
                            | TwinNodeKind::Panorama
                    )
                })
            {
                continue;
            }
            if skip_locked {
                let is_ground = layer.preset_id.as_deref() == Some("3d-ground")
                    || paired.is_some_and(Self::is_default_ground_v2_node);
                // Shanhaibi 1:1 editor parity: `selectable` controls runtime picking (`是否可选中`);
                // in Editor mode, visible unlocked 3D models (including `model-piece-v2` with
                // default `selectable: false`) remain clickable, while default ground (`3d-ground`)
                // still stays unselectable unless explicitly enabled.
                let non_selectable = paired.map_or(is_ground, |n| {
                    !n.visible
                        || ((is_ground || !is_editor) && !n.selectable)
                        || matches!(n.extra_props.get("locked"), Some(TwinPropValue::Bool(true)))
                        || matches!(
                            n.extra_props.get("isMap3d"),
                            Some(TwinPropValue::Bool(true))
                        )
                });
                if non_selectable {
                    continue;
                }
            }
            let (aabb_center, aabb_size) = paired
                .and_then(|n| self.node_world_bounds.get(&n.id))
                .or_else(|| self.node_world_bounds.get(&layer.id))
                .filter(|b| {
                    b.center.into_iter().chain(b.size).all(f32::is_finite)
                        && b.size.iter().any(|&v| v > 1e-4)
                })
                .map_or_else(
                    || {
                        let mut c = layer.center;
                        if paired.is_some_and(|n| {
                            matches!(
                                n.extra_props.get("originAtBase"),
                                Some(TwinPropValue::Bool(true))
                            )
                        }) {
                            c[1] += layer.size[1].abs() * 0.5;
                        }
                        (c, layer.size)
                    },
                    |b| (b.center, b.size),
                );
            let hit_dist = if let Some(terrain_node) =
                paired.filter(|n| n.kind == TwinNodeKind::Terrain)
                && let Some(tc) = self
                    .terrain_colliders
                    .iter()
                    .find(|c| c.node_id == terrain_node.id)
            {
                tc.raycast(ray_origin, ray_dir, false).map(|(_, d)| d)
            } else {
                ray_aabb_intersect(ray_origin, ray_dir, aabb_center, aabb_size)
            };
            if let Some(dist) = hit_dist
                && best.is_none_or(|(_, d)| dist < d)
            {
                best = Some((idx, dist));
            }
        }
        best
    }

    fn active_scene_camera_def(&self) -> Option<&TwinCameraDef> {
        resolve_active_camera(
            self.doc.active_board.twin_scene_doc.as_ref(),
            self.active_camera_id
                .as_deref()
                .or(self.camera_solver.active_camera_id.as_deref()),
        )
    }

    fn orbit_camera(&mut self, d_yaw: f32, d_pitch: f32) {
        let mut cam_def = self.active_scene_camera_def().cloned();
        let is_hybrid_25d = self
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .is_some_and(|t| {
                t.scene_settings.scene_mode == digitaltwin_scene::TwinSceneDimensionMode::Hybrid25d
            });
        if is_hybrid_25d {
            let mut def = cam_def.unwrap_or_default();
            def.limits.min_beta_deg = def.limits.min_beta_deg.max(15.0);
            def.limits.max_beta_deg = def.limits.max_beta_deg.min(68.0);
            cam_def = Some(def);
        }
        let is_cesium = cam_def
            .as_ref()
            .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
            || self
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .is_some_and(|t| t.scene_settings.use_cesium_camera);
        self.camera_solver.pose = self.doc.active_board.camera;
        self.camera_solver
            .apply_orbit_impulse(d_yaw, d_pitch, cam_def.as_ref());
        self.doc.active_board.camera = self.camera_solver.pose;
        if is_cesium && self.camera_solver.cesium_override_pose.is_some() {
            self.camera_solver.cesium_override_pose = Some(self.camera_solver.pose);
        }
        self.fly_to = None;
    }

    fn pan_camera(&mut self, dx: f32, dy: f32) {
        let cam_def = self.active_scene_camera_def().cloned();
        let is_cesium = cam_def
            .as_ref()
            .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
            || self
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .is_some_and(|t| t.scene_settings.use_cesium_camera);
        self.camera_solver.pose = self.doc.active_board.camera;
        self.camera_solver.apply_pan_delta(dx, dy, cam_def.as_ref());
        self.doc.active_board.camera = self.camera_solver.pose;
        if is_cesium && self.camera_solver.cesium_override_pose.is_some() {
            self.camera_solver.cesium_override_pose = Some(self.camera_solver.pose);
        }
        self.fly_to = None;
    }

    fn dolly_camera(&mut self, dy: f32) {
        let cam_def = self.active_scene_camera_def().cloned();
        let pivot = self.resolve_selected_focus_center();
        let is_cesium = cam_def
            .as_ref()
            .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
            || self
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .is_some_and(|t| t.scene_settings.use_cesium_camera);
        self.camera_solver.pose = self.doc.active_board.camera;
        self.camera_solver
            .apply_wheel_delta_around_pivot(dy, pivot, cam_def.as_ref());
        self.doc.active_board.camera = self.camera_solver.pose;
        if is_cesium && self.camera_solver.cesium_override_pose.is_some() {
            self.camera_solver.cesium_override_pose = Some(self.camera_solver.pose);
        }
        self.fly_to = None;
    }

    fn orbit_embedded_camera(
        &mut self,
        layer_id: &str,
        d_yaw: f32,
        d_pitch: f32,
    ) -> Option<CameraPose> {
        let (pose, cam_def, is_cesium) = {
            let board = self.find_embedded_board(layer_id)?;
            let solver_id = self
                .embedded_solvers
                .get(layer_id)
                .and_then(|s| s.active_camera_id.as_deref());
            let cam = resolve_active_camera(board.twin_scene_doc.as_ref(), solver_id).cloned();
            let is_cesium = cam
                .as_ref()
                .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
                || board
                    .twin_scene_doc
                    .as_ref()
                    .is_some_and(|t| t.scene_settings.use_cesium_camera);
            (board.camera, cam, is_cesium)
        };
        let solver = self
            .embedded_solvers
            .entry(layer_id.to_owned())
            .or_insert_with(|| CameraSolverState::new(pose));
        solver.pose = pose;
        solver.apply_orbit_impulse(d_yaw, d_pitch, cam_def.as_ref());
        let next_pose = solver.pose;
        if is_cesium && solver.cesium_override_pose.is_some() {
            solver.cesium_override_pose = Some(next_pose);
        }
        if let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
            board_mut.camera = next_pose;
        }
        Some(next_pose)
    }

    fn pan_embedded_camera(&mut self, layer_id: &str, dx: f32, dy: f32) -> Option<CameraPose> {
        let (pose, cam_def, is_cesium) = {
            let board = self.find_embedded_board(layer_id)?;
            let solver_id = self
                .embedded_solvers
                .get(layer_id)
                .and_then(|s| s.active_camera_id.as_deref());
            let cam = resolve_active_camera(board.twin_scene_doc.as_ref(), solver_id).cloned();
            let is_cesium = cam
                .as_ref()
                .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
                || board
                    .twin_scene_doc
                    .as_ref()
                    .is_some_and(|t| t.scene_settings.use_cesium_camera);
            (board.camera, cam, is_cesium)
        };
        let solver = self
            .embedded_solvers
            .entry(layer_id.to_owned())
            .or_insert_with(|| CameraSolverState::new(pose));
        solver.pose = pose;
        solver.apply_pan_delta(dx, dy, cam_def.as_ref());
        let next_pose = solver.pose;
        if is_cesium && solver.cesium_override_pose.is_some() {
            solver.cesium_override_pose = Some(next_pose);
        }
        if let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
            board_mut.camera = next_pose;
        }
        Some(next_pose)
    }

    fn dolly_embedded_camera(&mut self, layer_id: &str, dy: f32) -> Option<CameraPose> {
        let pivot = self.resolve_embedded_selected_focus_center(layer_id);
        let (pose, cam_def, is_cesium) = {
            let board = self.find_embedded_board(layer_id)?;
            let solver_id = self
                .embedded_solvers
                .get(layer_id)
                .and_then(|s| s.active_camera_id.as_deref());
            let cam = resolve_active_camera(board.twin_scene_doc.as_ref(), solver_id).cloned();
            let is_cesium = cam
                .as_ref()
                .is_some_and(|c| c.kind == TwinCameraKind::Cesium)
                || board
                    .twin_scene_doc
                    .as_ref()
                    .is_some_and(|t| t.scene_settings.use_cesium_camera);
            (board.camera, cam, is_cesium)
        };
        let solver = self
            .embedded_solvers
            .entry(layer_id.to_owned())
            .or_insert_with(|| CameraSolverState::new(pose));
        solver.pose = pose;
        solver.apply_wheel_delta_around_pivot(dy, pivot, cam_def.as_ref());
        let next_pose = solver.pose;
        if is_cesium && solver.cesium_override_pose.is_some() {
            solver.cesium_override_pose = Some(next_pose);
        }
        if let Some(board_mut) = self.find_embedded_board_mut(layer_id) {
            board_mut.camera = next_pose;
        }
        Some(next_pose)
    }

    fn has_animations(&self) -> bool {
        self.last_tick_ms <= self.tween_active_until_ms
            || self.doc.active_board.layers.iter().any(|l| {
                !l.hidden
                    && (l.widget_config.animate
                        || self.charts.get(&l.id).is_some_and(Chart::is_animated)
                        || self
                            .chart_interactions
                            .get(&l.id)
                            .is_some_and(digitaltwin_charts::paint::ChartInteraction::is_animating))
            })
    }

    fn count_layers(&self) -> (usize, usize) {
        let count_board = |b: &BoardLayerStack| -> (usize, usize) {
            let vis = b.layers.iter().filter(|l| !l.hidden).count();
            (vis, b.layers.len())
        };
        let (mut v, mut t) = count_board(&self.doc.active_board);
        if let Some(f) = &self.doc.foreboard {
            let (fv, ft) = count_board(f);
            v += fv;
            t += ft;
        }
        if let Some(b) = &self.doc.backboard {
            let (bv, bt) = count_board(b);
            v += bv;
            t += bt;
        }
        (v, t)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::{
        ActiveRole, BoardSettings, CameraPose, WidgetCategory, WidgetConfig, WidgetStyle,
    };
    use rustc_hash::FxHashMap;

    fn sample_doc(view: SceneView) -> CanvasDocument {
        CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".into(),
                name: "看板1".into(),
                view,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![
                    LayerNode {
                        id: "unlocked".into(),
                        name: "组件1".into(),
                        group_id: None,
                        parent_id: None,
                        category: WidgetCategory::Text,
                        preset_id: Some("text-kpi".into()),
                        center: [0.0, 0.5, 0.0],
                        size: [2.0, 1.0, 1.0],
                        color: [0.0, 0.54, 1.0],
                        hidden: false,
                        locked: false,
                        style: WidgetStyle::default(),
                        widget_config: WidgetConfig::default(),
                        has_chart: false,
                        twin_scene: None,
                        node_ext: None,
                    },
                    LayerNode {
                        id: "locked".into(),
                        name: "锁定组件".into(),
                        group_id: None,
                        parent_id: None,
                        category: WidgetCategory::Shape,
                        preset_id: None,
                        center: [0.0, 0.5, 0.0],
                        size: [2.0, 1.0, 1.0],
                        color: [1.0, 0.2, 0.2],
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
            selected_ids: Vec::new(),
            show_grid: true,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        }
    }

    #[test]
    fn pizza_rebuilds_on_reload_style_change_and_return_to_board() {
        use digitaltwin_charts::{ChartLayout, Row};

        let mut doc = sample_doc(SceneView::Board);
        doc.active_board.layers[0].id = "pizza".into();
        doc.active_board.layers[0].has_chart = true;
        doc.selected_ids = vec!["pizza".into()];
        let mut pizza = Chart {
            layout: ChartLayout::Pizza,
            rows: vec![Row {
                label: "橘子".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        // A non-pizza option may use NaN as a sentinel and must not force a rebuild.
        pizza.style.reference_values.push(f64::NAN);
        let charts = |chart: Chart| {
            FxHashMap::from_iter([
                ("pizza".to_owned(), chart),
                ("other".to_owned(), Chart::default()),
            ])
        };
        let mut state = TwinSurfaceState::new(
            doc.clone(),
            charts(pizza.clone()),
            FxHashMap::default(),
            0.0,
        );
        state.chart_interactions.entry("pizza".into()).or_default();
        state.chart_interactions.entry("other".into()).or_default();
        state.chart_hit_synced_pos = Some([12.0, 20.0]);
        state.dirty_draw = false;

        assert!(!state.reload_chart("missing"));
        assert!(!state.dirty_draw);
        assert!(state.reload_chart("pizza"));
        assert!(!state.chart_interactions.contains_key("pizza"));
        assert!(state.chart_interactions.contains_key("other"));
        assert_eq!(state.charts["pizza"].rows, pizza.rows);
        assert!(state.charts["pizza"].style.reference_values[0].is_nan());
        assert_eq!(state.doc.selected_ids, ["pizza"]);
        assert!(state.chart_hit_synced_pos.is_none());
        assert!(state.dirty_draw);

        state.chart_interactions.entry("pizza".into()).or_default();
        state.update_document(
            doc.clone(),
            charts(pizza.clone()),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert!(
            state.chart_interactions.contains_key("pizza"),
            "unchanged snapshots retain point positions"
        );
        let mut changed = pizza.clone();
        changed.style.tooltip_box_radius += 1.0;
        state.update_document(
            doc.clone(),
            charts(changed.clone()),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert!(
            !state.chart_interactions.contains_key("pizza"),
            "changed chart settings choose a new layout"
        );
        assert!(state.chart_interactions.contains_key("other"));

        state.chart_interactions.entry("pizza".into()).or_default();
        let mut other_board = doc.clone();
        other_board.active_board.id = "other-board".into();
        other_board.active_board.layers.clear();
        state.update_document(
            other_board,
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        state.update_document(
            doc,
            charts(changed),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert!(
            !state.chart_interactions.contains_key("pizza"),
            "returning to the board remounts its pizza"
        );
    }

    #[test]
    fn sankey_document_updates_restart_only_the_changed_graph() {
        use digitaltwin_charts::{ChartLayout, Row, Style};

        let sankey = |opacity: f32| {
            let mut style = Style::default();
            style.animate = true;
            style.sankey_link_opacity = opacity;
            Chart {
                layout: ChartLayout::Sankey,
                rows: vec![Row {
                    from: "A".into(),
                    to: "B".into(),
                    values: vec![Some(10.0)],
                    ..Row::default()
                }],
                series: vec![],
                palette: vec![0x1087_e4ff],
                style,
                ticks: vec![],
            }
        };
        let charts = |opacity| FxHashMap::from_iter([("sankey".to_owned(), sankey(opacity))]);
        let mut state = TwinSurfaceState::new(
            sample_doc(SceneView::Board),
            charts(0.6),
            FxHashMap::default(),
            0.0,
        );
        let interaction = state.chart_interactions.entry("sankey".into()).or_default();
        assert_eq!(
            interaction.animation_elapsed(&state.charts["sankey"], 5.0),
            0.0
        );
        state.update_document(
            sample_doc(SceneView::Board),
            charts(0.6),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        let interaction = state.chart_interactions.get_mut("sankey").unwrap();
        assert_eq!(
            interaction.animation_elapsed(&state.charts["sankey"], 5.5),
            0.5
        );
        state.update_document(
            sample_doc(SceneView::Board),
            charts(0.61),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        let interaction = state.chart_interactions.entry("sankey".into()).or_default();
        assert_eq!(
            interaction.animation_elapsed(&state.charts["sankey"], 8.0),
            0.0
        );
    }

    #[test]
    fn river_document_updates_restart_the_entrance_without_playback() {
        use digitaltwin_charts::{ChartLayout, Row, Style};

        let charts = |top| {
            let mut style = Style::default();
            style.animate = false;
            style.river_top = top;
            FxHashMap::from_iter([(
                "river".to_owned(),
                Chart {
                    layout: ChartLayout::Stream,
                    rows: vec![Row {
                        label: "day".into(),
                        values: vec![Some(10.0)],
                        ..Row::default()
                    }],
                    series: vec![],
                    palette: vec![0x1087_e4ff],
                    style,
                    ticks: vec![],
                },
            )])
        };
        let mut state = TwinSurfaceState::new(
            sample_doc(SceneView::Board),
            charts(10.0),
            FxHashMap::default(),
            0.0,
        );
        let interaction = state.chart_interactions.entry("river".into()).or_default();
        assert_eq!(
            interaction.animation_elapsed(&state.charts["river"], 5.0),
            0.0
        );
        state.update_document(
            sample_doc(SceneView::Board),
            charts(10.0),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        let interaction = state.chart_interactions.get_mut("river").unwrap();
        assert_eq!(
            interaction.animation_elapsed(&state.charts["river"], 5.5),
            0.5
        );
        state.update_document(
            sample_doc(SceneView::Board),
            charts(11.0),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        let interaction = state.chart_interactions.entry("river".into()).or_default();
        assert_eq!(
            interaction.animation_elapsed(&state.charts["river"], 8.0),
            0.0
        );
    }

    #[test]
    fn skips_locked_layer_and_commits_2d_drag() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Board),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        assert_eq!(s.doc.selected_ids, vec!["unlocked"]);

        s.pointer_move(700.0, 390.0, false, false);
        s.pointer_up(700.0, 390.0, true);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerTransformCommitted { id, .. } if id == "unlocked"
        )));
    }

    #[test]
    fn runtime_interaction_uses_visible_top_layer_and_ignores_drags() {
        let mut doc = sample_doc(SceneView::Board);
        doc.mode = RenderMode::Preview;
        doc.active_board.layers[1].style.opacity = 0.0;
        let mut fore = doc.active_board.clone();
        fore.layers.truncate(1);
        fore.layers[0].id = "foreground".into();
        fore.layers[0].locked = true;
        doc.foreboard = Some(fore);
        let mut surface =
            TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        surface.sync_viewport_size(1280.0, 720.0);
        surface.pointer_move(640.0, 360.0, false, false);
        surface.pointer_down(640.0, 360.0, 0, false, false, false);
        surface.pointer_move(650.0, 360.0, false, false);
        surface.pointer_up(640.0, 360.0, true);
        for _ in 0..2 {
            surface.pointer_down(640.0, 360.0, 0, false, false, false);
            surface.pointer_up(640.0, 360.0, true);
        }
        surface.pointer_leave();
        surface.doc.foreboard = None;
        surface.pointer_move(640.0, 360.0, false, false);
        let events: Vec<_> = surface
            .outgoing_events
            .iter()
            .filter_map(|event| match event {
                CanvasEvent::WidgetInteraction { layer_id, kind, .. } => {
                    Some((layer_id.as_str(), kind.as_str()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            events,
            [
                ("foreground", "layer-mouseenter"),
                ("foreground", "layer-click"),
                ("foreground", "layer-click"),
                ("foreground", "layer-dblclick"),
                ("foreground", "layer-mouseleave"),
                ("unlocked", "layer-mouseenter"),
            ]
        );
    }

    #[test]
    fn raycast_picks_3d_layer_and_orbits_camera() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        // Click near center where [0, 0.5, 0] sits in default camera view.
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.doc.selected_ids, vec!["unlocked"]);

        // Drag on empty corner to orbit camera.
        s.pointer_down(40.0, 40.0, 0, false, false, false);
        let orig_cam = s.doc.active_board.camera.position;
        s.pointer_move(140.0, 90.0, false, false);
        s.pointer_up(140.0, 90.0, true);
        assert_ne!(s.doc.active_board.camera.position, orig_cam);
    }

    #[test]
    fn orbit_drag_on_mesh_preserves_selection_while_click_selects_and_alt_drag_never_selects() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);

        // 1. Camera-selected / empty selected_ids: left-drag starting over mesh center orbits
        //    camera without overwriting `selected_ids` or emitting `SelectionChanged`.
        s.doc.selected_ids = vec!["cam-main".to_owned()];
        s.outgoing_events.clear();
        let orig_cam = s.doc.active_board.camera.position;
        let orig_layer_center = s.doc.active_board.layers[0].center;
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        assert_eq!(s.doc.selected_ids, vec!["cam-main"]);
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::SelectionChanged { .. })),
            "pointer_down over mesh must not emit SelectionChanged before pointer_up"
        );
        s.pointer_move(760.0, 390.0, false, false);
        s.pointer_up(760.0, 390.0, true);
        assert_ne!(s.doc.active_board.camera.position, orig_cam);
        assert_eq!(s.doc.active_board.layers[0].center, orig_layer_center);
        assert_eq!(s.doc.selected_ids, vec!["cam-main"]);
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::SelectionChanged { .. })),
            "orbit drag over mesh must preserve existing selection"
        );

        // 2. Alt+Left-click / Alt+Left-drag never overwrites `selected_ids` even without drag.
        s.outgoing_events.clear();
        s.key_down("AltLeft", false, false, true);
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.doc.selected_ids, vec!["cam-main"]);
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::SelectionChanged { .. })),
            "Alt+Left click/drag must never alter selection"
        );
        let cam_before_alt_drag = s.doc.active_board.camera.position;
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_move(540.0, 330.0, false, false);
        s.pointer_up(540.0, 330.0, true);
        s.key_up("AltLeft");
        assert_ne!(s.doc.active_board.camera.position, cam_before_alt_drag);
        assert_eq!(s.doc.selected_ids, vec!["cam-main"]);

        // 3. Click on mesh with <= 4px jitter selects the mesh on pointer_up.
        s.outgoing_events.clear();
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_move(643.0, 362.0, false, false);
        s.pointer_up(643.0, 362.0, true);
        assert_eq!(s.doc.selected_ids, vec!["unlocked"]);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::SelectionChanged { ids } if ids == &vec!["unlocked".to_owned()]
        )));

        // 4. Middle-drag pans camera without clearing selected_ids.
        s.outgoing_events.clear();
        let cam_before_pan = s.doc.active_board.camera.position;
        s.pointer_down(640.0, 360.0, 1, false, false, false);
        s.pointer_move(700.0, 390.0, false, false);
        s.pointer_up(700.0, 390.0, true);
        assert_ne!(s.doc.active_board.camera.position, cam_before_pan);
        assert_eq!(s.doc.selected_ids, vec!["unlocked"]);
    }

    #[test]
    fn gizmo_axis_translate_moves_only_along_dragged_axis() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.doc.selected_ids = vec!["unlocked".into()];
        s.set_gizmo_mode(GizmoMode::Translate);

        let (_, frame) = s.active_gizmo_frame().unwrap();
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let y_tip =
            crate::gizmo::project_world_point(frame.positive_tip(1), cam, &proj, s.viewport_size)
                .unwrap();
        let orig = s.doc.active_board.layers[0].center;

        s.pointer_down(y_tip[0], y_tip[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::AxisY));
        s.pointer_move(y_tip[0], y_tip[1] - 60.0, false, false);
        s.pointer_up(y_tip[0], y_tip[1] - 60.0, true);

        let moved = s.doc.active_board.layers[0].center;
        assert!((moved[0] - orig[0]).abs() < 1e-4);
        assert!((moved[2] - orig[2]).abs() < 1e-4);
        assert!(moved[1] > orig[1] + 0.2);
    }

    #[test]
    fn gizmo_rotate_ring_commits_rotation_deg() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.doc.selected_ids = vec!["unlocked".into()];
        s.set_gizmo_mode(GizmoMode::Rotate);

        let (_, frame) = s.active_gizmo_frame().unwrap();
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let ring = frame.ring_points(1);
        let p0 = crate::gizmo::project_world_point(ring[0], cam, &proj, s.viewport_size).unwrap();
        let p1 = crate::gizmo::project_world_point(ring[6], cam, &proj, s.viewport_size).unwrap();

        s.pointer_down(p0[0], p0[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::RotateY));
        s.pointer_move(p1[0], p1[1], false, false);
        s.pointer_up(p1[0], p1[1], true);

        let committed_rot = s.outgoing_events.iter().find_map(|e| match e {
            CanvasEvent::LayerTransformCommitted {
                rotation_deg: Some(deg),
                ..
            } => Some(*deg),
            _ => None,
        });
        assert!(committed_rot.is_some_and(|deg| deg.abs() > 15.0));
    }

    #[test]
    fn bevy_egui_hud_clicks_switch_modes_and_camera_views() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.doc.selected_ids = vec!["unlocked".into()];

        let layout = s.hud_3d_layout();
        // Legacy ProUI strip rects must NOT intercept pointer clicks over the 3D canvas.
        let rotate_pt = layout.tool_buttons[2].1.center();
        assert_eq!(layout.hit_test(rotate_pt), None);
        assert_eq!(layout.hit_test(layout.space_rect.center()), None);
        assert_eq!(layout.hit_test(layout.snap_rect.center()), None);

        s.set_gizmo_mode(GizmoMode::Rotate);
        assert_eq!(s.gizmo_mode, GizmoMode::Rotate);
        s.set_gizmo_space(GizmoSpace::Local);
        assert_eq!(s.gizmo_space, GizmoSpace::Local);
        s.set_gizmo_snap(true);
        assert!(s.gizmo_snap);

        // Click Top (+Y) compass axis and verify camera moved above target.
        let top_node = layout
            .axis_nodes
            .iter()
            .find(|n| n.preset == CameraViewPreset::Top)
            .unwrap();
        s.pointer_down(top_node.pos.x, top_node.pos.y, 0, false, false, false);
        assert!(s.doc.active_board.camera.position[1] > s.doc.active_board.camera.target[1] + 5.0);
    }

    #[test]
    fn orbit_click_on_model_keeps_selection_and_scale_gizmo_resizes() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.set_gizmo_mode(GizmoMode::Orbit);
        assert_eq!(s.gizmo_mode, GizmoMode::Orbit);

        // Clicking a model in Orbit mode selects it and does NOT clear on pointer_up.
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.doc.selected_ids, vec!["unlocked"]);

        // Switch to Scale mode and drag uniform center handle.
        s.set_gizmo_mode(GizmoMode::Scale);
        assert_eq!(s.gizmo_mode, GizmoMode::Scale);

        let (_, frame) = s.active_gizmo_frame().unwrap();
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let origin_2d =
            crate::gizmo::project_world_point(frame.origin, cam, &proj, s.viewport_size).unwrap();
        let orig_size = s.doc.active_board.layers[0].size;
        s.pointer_down(origin_2d[0], origin_2d[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::ScaleUniform));
        s.pointer_move(origin_2d[0] + 50.0, origin_2d[1] - 30.0, false, false);
        s.pointer_up(origin_2d[0] + 50.0, origin_2d[1] - 30.0, true);
        assert!(s.doc.active_board.layers[0].size[0] > orig_size[0] + 0.1);
        assert!(s.doc.active_board.layers[0].size[1] > orig_size[1] + 0.05);
    }

    #[test]
    fn same_frame_runtime_click_emits_chart_element_clicked_without_draw_and_avoids_stale_hits() {
        use digitaltwin_charts::{Chart, ChartLayout, Row, Series, Style};

        let mut doc = sample_doc(SceneView::Board);
        doc.mode = RenderMode::Preview;
        doc.active_board.settings.width_px = 400.0;
        doc.active_board.settings.height_px = 300.0;
        let (center, size) =
            board_rect_to_world(Rect2D::new(0.0, 0.0, 400.0, 300.0), 0.0, 1.0, 400.0, 300.0);
        doc.active_board.layers = vec![LayerNode {
            id: "pie-1".into(),
            name: "Pie".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Chart,
            preset_id: None,
            center,
            size,
            color: [0.2, 0.6, 0.9],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: true,
            twin_scene: None,
            node_ext: None,
        }];
        let mut s0 = Series::default();
        s0.label = "S0".into();
        s0.color = 0x38a2_f4ff;
        let mut style = Style::default();
        style.tooltip = false;
        style.legend = false;
        let chart = Chart {
            layout: ChartLayout::Pie,
            rows: vec![
                Row {
                    label: "SliceA".into(),
                    values: vec![Some(50.0)],
                    ..Row::default()
                },
                Row {
                    label: "SliceB".into(),
                    values: vec![Some(50.0)],
                    ..Row::default()
                },
            ],
            series: vec![s0],
            palette: vec![0x38a2_f4ff, 0x22c5_5eff],
            style,
            ticks: Vec::new(),
        };
        let mut charts = FxHashMap::default();
        charts.insert("pie-1".to_owned(), chart);

        let mut s = TwinSurfaceState::new(doc, charts, FxHashMap::default(), 0.0);
        s.sync_viewport_size(400.0, 300.0);

        // Same-frame tap on right half (SliceA, data_index=0) with NO intermediate draw().
        s.pointer_down(250.0, 150.0, 0, false, false, false);
        s.pointer_up(250.0, 150.0, true);
        let first_click = s
            .outgoing_events
            .iter()
            .find_map(|e| match e {
                CanvasEvent::ChartElementClicked {
                    layer_id,
                    series_index,
                    data_index,
                    category,
                    ..
                } => Some((
                    layer_id.clone(),
                    *series_index,
                    *data_index,
                    category.clone(),
                )),
                _ => None,
            })
            .expect("same-frame pointer_down + pointer_up must emit ChartElementClicked");
        assert_eq!(
            first_click,
            ("pie-1".into(), 0, 0, "SliceA".into()),
            "expected SliceA click with series_index=0, data_index=0"
        );
        s.outgoing_events.clear();

        // A chart row reordered by binding still reports its original data-row index.
        s.charts.get_mut("pie-1").unwrap().rows[0].source_indices = vec![Some(1)];
        s.pointer_down(250.0, 150.0, 0, false, false, false);
        s.pointer_up(250.0, 150.0, true);
        assert!(s.outgoing_events.iter().any(|event| matches!(
            event,
            CanvasEvent::ChartElementClicked { data_index: 1, category, .. } if category == "SliceA"
        )));
        s.outgoing_events.clear();

        // Simulate a prior hover on SliceB (left half) with synced chart_hit_synced_pos,
        // then immediately click empty corner padding inside the chart layer without draw().
        s.pointer_move(150.0, 150.0, false, false);
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let interaction = s.chart_interactions.entry("pie-1".into()).or_default();
        digitaltwin_charts::paint::draw_interactive(
            &painter,
            &s.charts["pie-1"],
            rect,
            digitaltwin_charts::paint::ChartPointer {
                position: Some(pos2(150.0, 150.0)),
                ..Default::default()
            },
            interaction,
            digitaltwin_charts::paint::ChartTime {
                elapsed: 0.0,
                unix_seconds: 0.0,
            },
            None,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(s.chart_interactions["pie-1"].last_hit().is_some());
        s.chart_hit_synced_pos = s.pointer_pos;

        // Now tap empty corner (10.0, 10.0) without any draw() in between.
        s.pointer_down(10.0, 10.0, 0, false, false, false);
        s.pointer_up(10.0, 10.0, true);
        let stale_click = s
            .outgoing_events
            .iter()
            .find(|e| matches!(e, CanvasEvent::ChartElementClicked { .. }));
        assert!(
            stale_click.is_none(),
            "clicking empty chart padding after moving from SliceB must not emit stale hit: {stale_click:?}"
        );
    }

    #[test]
    fn updates_and_preserves_kit_snapshots_across_transitions() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Board),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let kit = KitVisual::default();
        assert!(s.update_kit("unlocked", kit.clone()));
        assert!(!s.update_kit("nonexistent", kit.clone()));
        assert!(s.kits.contains_key("unlocked"));

        let next_doc = sample_doc(SceneView::Board);
        s.update_document(
            next_doc,
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert!(s.kits.is_empty());

        let mut prev_kits = FxHashMap::default();
        prev_kits.insert("prev-kit".to_owned(), kit);
        s.trigger_transition(
            sample_doc(SceneView::Board).active_board,
            FxHashMap::default(),
            FxHashMap::default(),
            prev_kits,
            CarouselAnimation::Fade,
            0.5,
        );
        assert!(s.kits.contains_key("prev-kit"));
    }

    fn hierarchy_layer(
        id: &str,
        parent_id: Option<&str>,
        group_id: Option<&str>,
        board_rect: Rect2D,
        locked: bool,
    ) -> LayerNode {
        let (center, size) = board_rect_to_world(board_rect, 0.0, 1.0, 1920.0, 1080.0);
        LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: group_id.map(str::to_owned),
            parent_id: parent_id.map(str::to_owned),
            category: WidgetCategory::Suite,
            preset_id: Some("kit-panel".into()),
            center,
            size,
            color: [0.0, 0.5, 1.0],
            hidden: false,
            locked,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn parent_hierarchy_selects_topmost_root_and_drags_entire_subtree_with_multi_move() {
        let mut doc = sample_doc(SceneView::Board);
        doc.active_board.layers = vec![
            hierarchy_layer(
                "root",
                None,
                Some("kit-grp"),
                Rect2D::new(0.0, 0.0, 1920.0, 1080.0),
                false,
            ),
            hierarchy_layer(
                "panel",
                Some("root"),
                Some("kit-grp"),
                Rect2D::new(100.0, 100.0, 400.0, 300.0),
                false,
            ),
            hierarchy_layer(
                "leaf",
                Some("panel"),
                Some("kit-grp"),
                Rect2D::new(150.0, 150.0, 200.0, 60.0),
                false,
            ),
            hierarchy_layer(
                "locked_leaf",
                Some("panel"),
                Some("kit-grp"),
                Rect2D::new(150.0, 230.0, 200.0, 40.0),
                true,
            ),
        ];
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 1000.0);
        s.sync_viewport_size(1280.0, 720.0);

        // Single click on leaf (150+100=250, 150+30=180 in 1920x1080 -> 166.7, 120 in 1280x720) selects ONLY ["root"].
        let scale = 1280.0 / 1920.0;
        let lx = 250.0 * scale;
        let ly = 180.0 * scale;
        s.pointer_down(lx, ly, 0, false, false, false);
        assert_eq!(s.doc.selected_ids, vec!["root"]);

        let orig_leaf_center = s.doc.active_board.layers[2].center;
        let orig_locked_center = s.doc.active_board.layers[3].center;
        s.pointer_move(lx + 60.0, ly + 30.0, false, false);
        s.pointer_up(lx + 60.0, ly + 30.0, true);

        // Root, panel, and unlocked leaf moved together; locked_leaf stayed put.
        assert_ne!(s.doc.active_board.layers[2].center, orig_leaf_center);
        assert_eq!(s.doc.active_board.layers[3].center, orig_locked_center);

        let moved_ids: Vec<String> = s
            .outgoing_events
            .iter()
            .find_map(|e| match e {
                CanvasEvent::MultiMoveCommitted { moves, .. } => {
                    Some(moves.iter().map(|m| m.id.clone()).collect())
                }
                _ => None,
            })
            .expect("dragging container with descendants must emit MultiMoveCommitted");
        assert_eq!(moved_ids, vec!["root", "panel", "leaf"]);
    }

    #[test]
    fn board_group_drag_moves_individually_locked_children() {
        let mut doc = sample_doc(SceneView::Board);
        let mut panel = hierarchy_layer(
            "panel",
            None,
            None,
            Rect2D::new(100.0, 100.0, 400.0, 300.0),
            false,
        );
        panel.preset_id = Some("board-group-panel".into());
        doc.active_board.layers = vec![
            panel,
            hierarchy_layer(
                "locked_child",
                Some("panel"),
                None,
                Rect2D::new(150.0, 150.0, 200.0, 60.0),
                true,
            ),
        ];
        let mut surface =
            TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 1000.0);
        surface.sync_viewport_size(1280.0, 720.0);
        let (x, y) = (250.0 * 1280.0 / 1920.0, 180.0 * 720.0 / 1080.0);
        let child_center = surface.doc.active_board.layers[1].center;
        surface.pointer_down(x, y, 0, false, false, false);
        surface.pointer_move(x + 60.0, y + 30.0, false, false);
        surface.pointer_up(x + 60.0, y + 30.0, true);
        assert_ne!(surface.doc.active_board.layers[1].center, child_center);
        assert!(surface.doc.active_board.layers[1].locked);
        assert!(surface.outgoing_events.iter().any(|event| matches!(event,
            CanvasEvent::MultiMoveCommitted { moves, .. }
                if moves.iter().any(|item| item.id == "locked_child")
        )));
    }

    #[test]
    fn parent_hierarchy_drills_in_on_double_click_or_ctrl_and_keeps_drilled_selection() {
        let mut doc = sample_doc(SceneView::Board);
        doc.active_board.layers = vec![
            hierarchy_layer(
                "root",
                None,
                Some("kit-grp"),
                Rect2D::new(0.0, 0.0, 1920.0, 1080.0),
                false,
            ),
            hierarchy_layer(
                "panel",
                Some("root"),
                Some("kit-grp"),
                Rect2D::new(100.0, 100.0, 400.0, 300.0),
                false,
            ),
            hierarchy_layer(
                "leaf",
                Some("panel"),
                Some("kit-grp"),
                Rect2D::new(150.0, 150.0, 200.0, 60.0),
                false,
            ),
        ];
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 1000.0);
        s.sync_viewport_size(1280.0, 720.0);
        let scale = 1280.0 / 1920.0;
        let lx = 250.0 * scale;
        let ly = 180.0 * scale;

        // First click -> root; second quick click -> exact hit "leaf".
        s.pointer_down(lx, ly, 0, false, false, false);
        s.pointer_up(lx, ly, true);
        assert_eq!(s.doc.selected_ids, vec!["root"]);

        s.step_frame(1150.0);
        s.pointer_down(lx, ly, 0, false, false, false);
        s.pointer_up(lx, ly, true);
        assert_eq!(s.doc.selected_ids, vec!["leaf"]);

        // Clicking the drilled-in leaf later does NOT snap back to root.
        s.step_frame(2000.0);
        s.pointer_down(lx, ly, 0, false, false, false);
        s.pointer_up(lx, ly, true);
        assert_eq!(s.doc.selected_ids, vec!["leaf"]);

        // Clicking outside leaf (on root background) resets back to root.
        s.step_frame(3000.0);
        s.pointer_down(900.0 * scale, 900.0 * scale, 0, false, false, false);
        s.pointer_up(900.0 * scale, 900.0 * scale, true);
        assert_eq!(s.doc.selected_ids, vec!["root"]);

        // Ctrl+click directly drills into "leaf".
        s.step_frame(4000.0);
        s.pointer_down(lx, ly, 0, false, true, false);
        s.pointer_up(lx, ly, true);
        assert_eq!(s.doc.selected_ids, vec!["leaf"]);
    }

    #[test]
    fn parent_hierarchy_helpers_handle_cycles_and_preserve_legacy_flat_groups() {
        let mut cyc_a = hierarchy_layer(
            "a",
            Some("b"),
            None,
            Rect2D::new(0.0, 0.0, 100.0, 100.0),
            false,
        );
        let cyc_b = hierarchy_layer(
            "b",
            Some("a"),
            None,
            Rect2D::new(0.0, 0.0, 100.0, 100.0),
            false,
        );
        cyc_a.parent_id = Some("b".into());
        let layers = vec![cyc_a, cyc_b];
        assert_eq!(topmost_ancestor_id(&layers, "a"), "b");
        assert_eq!(collect_descendant_ids(&layers, "a"), vec!["b"]);

        // Legacy flat group_id without parent_id still selects all group members together.
        let mut doc = sample_doc(SceneView::Board);
        doc.active_board.layers = vec![
            hierarchy_layer(
                "g1",
                None,
                Some("flat-grp"),
                Rect2D::new(100.0, 100.0, 200.0, 100.0),
                false,
            ),
            hierarchy_layer(
                "g2",
                None,
                Some("flat-grp"),
                Rect2D::new(400.0, 100.0, 200.0, 100.0),
                false,
            ),
        ];
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let scale = 1280.0 / 1920.0;
        s.pointer_down(200.0 * scale, 150.0 * scale, 0, false, false, false);
        assert_eq!(s.doc.selected_ids, vec!["g1", "g2"]);
    }

    #[test]
    fn classify_gpu_adapter_detects_software_rasterizers_and_tiers() {
        let (tier, sw) = classify_gpu_adapter("Cpu", "SwiftShader Device", "webgl2");
        assert!(sw);
        assert!(tier.starts_with("software"));

        for name in [
            "llvmpipe (LLVM 15.0.0)",
            "softpipe",
            "Mesa OffScreen",
            "Microsoft Basic Render Driver",
        ] {
            let (_, is_sw) = classify_gpu_adapter("Other", name, "webgl2");
            assert!(is_sw, "expected software rasterizer for {name}");
        }

        let (disc_tier, disc_sw) = classify_gpu_adapter("DiscreteGpu", "Apple M3 Max", "webgpu");
        assert!(!disc_sw);
        assert!(disc_tier.starts_with("discrete"));

        let (int_tier, int_sw) = classify_gpu_adapter("IntegratedGpu", "Intel Iris", "webgpu");
        assert!(!int_sw);
        assert!(int_tier.starts_with("integrated"));
    }

    #[test]
    fn telemetry_updated_reports_all_threshold_warning_codes() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument {
            mercator_clamped: true,
            ..Default::default()
        };
        twin.scene_settings.quality.disable_prepass = true;
        twin.scene_settings.light3d.mode = TwinLight3dMode::On;
        twin.scene_settings.post_process.ssr.enabled = true;
        twin.scene_settings.post_process.bloom.enabled = true;
        twin.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "far-node".to_owned(),
            name: "FarTower".to_owned(),
            position: [1_500.0, 0.0, 0.0],
            ..digitaltwin_scene::TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let input = FrameTelemetryInput {
            fps_override: Some(22.5),
            draw_calls: 1_250,
            vertices: 1_500_000,
            max_texture_px: 2_048,
            memory_mb: 64.0,
            gpu_tier: "software (webgl2: SwiftShader)".to_owned(),
            software_rasterizer: true,
            light3d_active: false,
            prepass_active_override: None,
            idle_throttled: false,
        };
        s.step_frame_with_telemetry(600.0, input);

        let evt = s
            .outgoing_events
            .iter()
            .find(|e| matches!(e, CanvasEvent::TelemetryUpdated { .. }))
            .expect("must emit TelemetryUpdated");
        match evt {
            CanvasEvent::TelemetryUpdated {
                fps,
                draw_calls,
                vertices,
                max_texture_px,
                light3d_active,
                origin_distance_m,
                mercator_clamped,
                warning_codes,
                prepass_active,
                high_cost_fx_count,
                ..
            } => {
                assert_eq!(*fps, 22.5);
                assert_eq!(*draw_calls, 1_250);
                assert_eq!(*vertices, 1_500_000);
                assert_eq!(*max_texture_px, 2_048);
                assert!(*light3d_active);
                assert!(*origin_distance_m >= 1_500.0);
                assert!(*mercator_clamped);
                assert!(!*prepass_active);
                assert!(*high_cost_fx_count >= 2);
                for expected in [
                    TelemetryWarningCode::DrawCallsExceeded,
                    TelemetryWarningCode::VerticesExceeded,
                    TelemetryWarningCode::TextureSizeExceeded,
                    TelemetryWarningCode::LowFps,
                    TelemetryWarningCode::OriginDistanceExceeded,
                    TelemetryWarningCode::MercatorClamped,
                    TelemetryWarningCode::PrepassDisabled,
                    TelemetryWarningCode::Light3dActive,
                    TelemetryWarningCode::SoftwareRasterizer,
                ] {
                    assert!(
                        warning_codes.contains(&expected),
                        "missing warning code {expected:?}"
                    );
                }
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    fn embedded_board_doc(mouse_through: bool, should_load: bool) -> CanvasDocument {
        let mut doc = sample_doc(SceneView::Board);
        doc.mode = RenderMode::Preview;
        let (center, size) = board_rect_to_world(
            Rect2D::new(320.0, 140.0, 1280.0, 800.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        let mut v2 = digitaltwin_scene::TwinSceneDocument::default();
        v2.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "Main".to_owned(),
            pose: CameraPose {
                position: [0.0, 2.0, 8.0],
                target: [0.0, 1.0, 0.0],
            },
            presets: vec![digitaltwin_scene::TwinCameraPresetView {
                id: "vp-1".to_owned(),
                name: "Overview".to_owned(),
                position: [4.0, 6.0, 10.0],
                target: [0.0, 0.5, 0.0],
                duration_sec: 0.5,
                ..digitaltwin_scene::TwinCameraPresetView::default()
            }],
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        v2.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-cesium".to_owned(),
            name: "Cesium相机".to_owned(),
            kind: TwinCameraKind::Cesium,
            pose: CameraPose {
                position: [0.0, 2.0, 8.0],
                target: [0.0, 1.0, 0.0],
            },
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        v2.nodes.push(TwinSceneNode {
            id: "target-bldg-main".to_owned(),
            name: "MainBldg".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Primitive,
            selectable: true,
            position: [0.0, 1.0, 0.0],
            scale: [2.4, 3.0, 2.4],
            ..TwinSceneNode::default()
        });
        let twin_board = BoardLayerStack {
            id: "twin-sub".to_owned(),
            name: "3D".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose {
                position: [0.0, 2.0, 8.0],
                target: [0.0, 1.0, 0.0],
            },
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(v2),
        };
        doc.active_board.layers.push(LayerNode {
            id: "whaletwin-layer".to_owned(),
            name: "鲸孪生".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-whaletwin".to_owned()),
            center,
            size,
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                mouse_through,
                should_load,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: Some(Box::new(twin_board)),
            node_ext: None,
        });
        doc
    }

    #[test]
    fn interaction_pick_scopes_embedded_nodes_without_selecting_the_layer() {
        let mut doc = embedded_board_doc(false, true);
        doc.mode = RenderMode::Editor;
        doc.zoom = ZoomMode::Percent(70.0);
        doc.pan_offset = [15.0, -12.0];
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        state.sync_viewport_size(1280.0, 720.0);
        let (_, _, rect) = find_embedded_twin(
            &state.doc,
            Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0)),
            state.last_transform,
        )
        .expect("the example contains one embedded scene");
        let center = rect.center();
        let before = state.doc.selected_ids.clone();
        let by_bounds = |_: &str, _, _, distance| Some(distance);
        assert_eq!(
            state
                .pick_interaction_target(center.x, center.y, false, &by_bounds)
                .as_deref(),
            Some("whaletwin-layer::target-bldg-main")
        );
        assert_eq!(
            state
                .pick_interaction_target(center.x, center.y, true, &by_bounds)
                .as_deref(),
            Some("whaletwin-layer")
        );
        assert_eq!(state.doc.selected_ids, before);
        assert!(
            state
                .pick_interaction_target(-50.0, -50.0, false, &by_bounds)
                .is_none()
        );
    }

    #[test]
    fn billboard_hit_is_local_to_its_viewport_and_respects_click_through() {
        let doc = embedded_board_doc(false, true);
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        state.marker_billboards = Some(MarkerBillboards {
            layer_id: "slot".into(),
            viewport: Rect::from_min_size(pos2(280.0, 180.0), vec2(400.0, 200.0)),
            panels: vec![Rect::from_min_size(pos2(310.0, 220.0), vec2(50.0, 30.0))],
            candidates: vec![OverlayMarkerHitCandidate {
                node_id: "cameras".into(),
                item_key: "camera-2".into(),
                screen_xy: [40.0, 70.0],
                screen_top_xy: Some([40.0, -10.0]),
                hit_radius_px: 7.0,
                simultaneous_select: false,
                click_to_deselect: false,
                disable_click: true,
                popup_panel_uid: None,
            }],
        });
        assert_eq!(state.marker_at("slot", 322.0, 205.0), None);
        let billboards = state.marker_billboards.as_mut().expect("cached billboards");
        billboards.candidates[0].disable_click = false;
        assert_eq!(
            state.marker_at("slot", 322.0, 205.0),
            Some(("cameras", "camera-2"))
        );
        assert_eq!(state.marker_at("other", 322.0, 205.0), None);
        assert_eq!(state.marker_at("slot", 320.0, 177.0), None);
        assert_eq!(state.marker_at("slot", 320.0, 230.0), None);
        assert_eq!(state.marker_at("slot", 328.0, 205.0), None);
    }

    #[test]
    fn visible_marker_label_blocks_the_object_behind_it() {
        let doc = embedded_board_doc(false, true);
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let (_, _, rect) = find_embedded_twin(
            &s.doc,
            Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0)),
            s.last_transform,
        )
        .expect("embedded twin rect");
        let center = rect.center();
        s.marker_label_hits.push(MarkerLabelHit {
            layer_id: "whaletwin-layer".into(),
            node_id: "meter".into(),
            item_key: "point".into(),
            rect: Rect::from_center_size(center, vec2(90.0, 40.0)),
        });
        s.pointer_down(center.x, center.y, 0, false, false, false);
        s.pointer_up(center.x, center.y, true);
        s.pointer_move(0.0, 0.0, false, false);
        assert_eq!(s.marker_click_pos, Some([center.x, center.y]));
        assert!(s.clicked_this_frame);
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::ObjectClicked { .. }))
        );
        assert!(s.embedded.selected_node_id.is_none());
    }

    #[test]
    fn embedded_3d_board_supports_orbit_dolly_hover_pick_and_respects_mouse_through_and_overlays() {
        // 1. Interactive embedded 3D orbit, dolly, hover, and click under zoomed/panned board
        let mut doc = embedded_board_doc(false, true);
        doc.zoom = ZoomMode::Percent(80.0);
        doc.pan_offset = [40.0, -20.0];
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        let initial_board_cam = s.doc.active_board.camera;
        let initial_pan = s.doc.pan_offset;
        let (_, _, sub_rect) = find_embedded_twin(
            &s.doc,
            Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0)),
            s.last_transform,
        )
        .expect("embedded twin rect");
        let cx = sub_rect.center().x;
        let cy = sub_rect.center().y;

        // Hover over center hits "target-bldg-main"
        s.pointer_move(cx, cy, false, false);
        assert_eq!(
            s.embedded.hovered_node_id.as_deref(),
            Some("target-bldg-main")
        );
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverEnter { node_id, .. } if node_id == "target-bldg-main"
        )));

        // Click without drag selects & emits ObjectClicked + LayerSelected
        s.outgoing_events.clear();
        s.pointer_down(cx, cy, 0, false, false, false);
        s.pointer_up(cx, cy, true);
        assert_eq!(
            s.embedded.selected_node_id.as_deref(),
            Some("target-bldg-main")
        );
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectClicked { node_id, .. } if node_id == "target-bldg-main"
        )));
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerSelected { node_id: Some(n), .. } if n == "target-bldg-main"
        )));

        // Drag inside embedded sub-rect orbits twin_scene.camera without touching board camera/pan
        let before_twin_cam = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        s.pointer_down(cx, cy, 0, false, false, false);
        s.pointer_move(cx + 80.0, cy + 30.0, false, false);
        s.pointer_up(cx + 80.0, cy + 30.0, true);
        let after_orbit_cam = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_ne!(after_orbit_cam.position, before_twin_cam.position);
        assert_eq!(s.doc.active_board.camera, initial_board_cam);
        assert_eq!(s.doc.pan_offset, initial_pan);

        // Wheel inside embedded sub-rect dollies embedded camera
        s.wheel(cx, cy, 0.0, -120.0, false, false);
        let after_dolly_cam = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_ne!(after_dolly_cam.position, after_orbit_cam.position);

        // 2. Foreboard non-mouse_through widget on top intercepts click instead of orbiting 3D
        let mut doc_occluded = embedded_board_doc(false, true);
        let (fc, fs) = board_rect_to_world(
            Rect2D::new(760.0, 340.0, 400.0, 400.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        doc_occluded.foreboard = Some(BoardLayerStack {
            id: "fore".to_owned(),
            name: "Fore".to_owned(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![LayerNode {
                id: "fore-btn".to_owned(),
                name: "Button".to_owned(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::Control,
                preset_id: Some("control-button".to_owned()),
                center: fc,
                size: fs,
                color: [1.0, 1.0, 1.0],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            }],
            twin_scene_doc: None,
        });
        let mut s_occ = TwinSurfaceState::new(
            doc_occluded,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s_occ.sync_viewport_size(1280.0, 720.0);
        let occ_cam_before = s_occ
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        s_occ.pointer_down(640.0, 360.0, 0, false, false, false);
        s_occ.pointer_move(720.0, 400.0, false, false);
        s_occ.pointer_up(720.0, 400.0, true);
        let occ_cam_after = s_occ
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_eq!(occ_cam_after, occ_cam_before);

        // 3. mouse_through == true skips runtime hit & blocks embedded 3D orbit, while Editor still picks it
        let mut s_pass = TwinSurfaceState::new(
            embedded_board_doc(true, true),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s_pass.sync_viewport_size(1280.0, 720.0);
        assert_ne!(
            s_pass.runtime_layer_at(640.0, 360.0),
            Some("whaletwin-layer")
        );
        let pass_cam_before = s_pass
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        s_pass.pointer_down(640.0, 360.0, 0, false, false, false);
        s_pass.pointer_move(740.0, 410.0, false, false);
        s_pass.pointer_up(740.0, 410.0, true);
        let pass_cam_after = s_pass
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_eq!(pass_cam_after, pass_cam_before);
        // Editor mode still selects mouse_through layer
        let board_pt = s_pass.last_transform.viewport_to_board_point(640.0, 360.0);
        assert!(
            hit_test_2d_layers(
                &s_pass.doc.active_board.layers,
                board_pt,
                1920.0,
                1080.0,
                true
            )
            .is_some()
        );
    }

    #[test]
    fn key_binary_camera_and_cesium_bridge_methods_update_state_and_emit_events() {
        let mut s = TwinSurfaceState::new(
            embedded_board_doc(false, true),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);

        s.key_down("KeyW", false, false, false);
        assert!(s.input_keys.pressed.contains("KeyW"));
        s.key_up("KeyW");
        assert!(!s.input_keys.pressed.contains("KeyW"));

        s.set_pointer_lock(true);
        assert!(s.input_keys.pointer_locked);
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::PointerLockChanged { locked: true, .. }))
        );
        s.key_down("Escape", false, false, false);
        assert!(!s.input_keys.pointer_locked);

        s.queue_binary_asset(
            "/assets/env.hdr".to_owned(),
            "image/vnd.radiance".to_owned(),
            vec![1, 2, 3],
        );
        assert_eq!(s.pending_binary_assets.len(), 1);

        s.set_active_camera("cam-main").expect("set active cam");
        assert_eq!(s.active_camera_id.as_deref(), Some("cam-main"));

        s.fly_to_camera_preset("", "vp-1", Some(0.4))
            .expect("fly to preset");
        assert!(s.fly_to.is_some());
        s.step_frame(250.0);
        s.step_frame(500.0);
        assert!(s.fly_to.is_none());
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::PresetViewReached { preset_id, .. } if preset_id == "vp-1"
        )));

        // E4 guard: Cesium pose does not overwrite active ArcRotate camera.
        let before_cesium_guard = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        s.set_cesium_camera_pose([10.0, 20.0, 30.0], [1.0, 2.0, 3.0]);
        let after_cesium_guard = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_eq!(after_cesium_guard, before_cesium_guard);

        // Switching active camera to Cesium enables Cesium pose sync (`E4`).
        s.set_active_camera("cam-cesium").expect("switch to cesium");
        s.set_cesium_camera_pose([10.0, 20.0, 30.0], [1.0, 2.0, 3.0]);
        let cam = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_eq!(cam.position, [10.0, 20.0, 30.0]);
        assert_eq!(cam.target, [1.0, 2.0, 3.0]);

        // Interactive orbit + wheel dolly under Cesium must move and persist across step_frame.
        let before_nav = cam;
        s.orbit_embedded_camera("whaletwin-layer", 0.25, -0.1)
            .expect("cesium embedded orbit succeeds");
        let after_dolly = s
            .dolly_embedded_camera("whaletwin-layer", -180.0)
            .expect("cesium embedded dolly succeeds");
        assert_ne!(after_dolly, before_nav);
        s.step_frame(550.0);
        let after_step = s
            .doc
            .active_board
            .layers
            .last()
            .expect("whaletwin")
            .twin_scene
            .as_ref()
            .expect("twin")
            .camera;
        assert_eq!(after_step, after_dolly);
    }

    #[test]
    fn editor_board_mouse_through_skips_move_and_resize_and_preserves_tree_selection() {
        // 1. Tree-selected `mouse_through == true` layer must not move or lose selection on canvas drag
        // when no opaque layer lies underneath.
        let mut doc = embedded_board_doc(true, true);
        doc.mode = RenderMode::Editor;
        doc.active_board
            .layers
            .retain(|l| l.id == "whaletwin-layer");
        doc.selected_ids = vec!["whaletwin-layer".to_owned()];
        let twin_layer = doc.active_board.layers[0].clone();
        let initial_center = twin_layer.center;
        let initial_size = twin_layer.size;
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        s.pointer_down(640.0, 360.0, 0, false, false, false);
        assert!(
            s.gesture.is_none(),
            "mouse_through layer must not start Move2D or Marquee2D when selected"
        );
        s.pointer_move(780.0, 420.0, false, false);
        s.pointer_up(780.0, 420.0, true);
        let after_drag = &s.doc.active_board.layers[0];
        assert_eq!(after_drag.center, initial_center);
        assert_eq!(after_drag.size, initial_size);
        assert_eq!(s.doc.selected_ids, vec!["whaletwin-layer"]);

        // Dragging a resize handle of a selected `mouse_through` layer must not start Resize2D.
        let transform = s.recompute_transform(false);
        let rect = layer_rect_on_board(&twin_layer, 1920.0, 1080.0);
        let vp_rect = transform.board_rect_to_viewport(rect);
        s.pointer_down(
            vp_rect.x + vp_rect.w,
            vp_rect.y + vp_rect.h,
            0,
            false,
            false,
            false,
        );
        assert!(s.gesture.is_none());
        s.pointer_move(
            vp_rect.x + vp_rect.w - 40.0,
            vp_rect.y + vp_rect.h - 40.0,
            false,
            false,
        );
        s.pointer_up(
            vp_rect.x + vp_rect.w - 40.0,
            vp_rect.y + vp_rect.h - 40.0,
            true,
        );
        assert_eq!(s.doc.active_board.layers[0].size, initial_size);

        // 2. Dragging over a `mouse_through` layer with an opaque layer underneath hits and moves the underneath layer.
        let mut doc_stacked = embedded_board_doc(true, true);
        doc_stacked.mode = RenderMode::Editor;
        let (bc, bs) = board_rect_to_world(
            Rect2D::new(500.0, 250.0, 600.0, 400.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        let under_layer = LayerNode {
            id: "under-box".to_owned(),
            name: "底层框".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: bc,
            size: bs,
            color: [0.3, 0.5, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let insert_idx = doc_stacked.active_board.layers.len().saturating_sub(1);
        doc_stacked
            .active_board
            .layers
            .insert(insert_idx, under_layer);
        let mut s_stacked =
            TwinSurfaceState::new(doc_stacked, FxHashMap::default(), FxHashMap::default(), 0.0);
        s_stacked.sync_viewport_size(1280.0, 720.0);
        let under_before = s_stacked
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "under-box")
            .expect("under-box")
            .center;
        let twin_before = s_stacked
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "whaletwin-layer")
            .expect("whaletwin-layer")
            .center;

        // Viewport (500, 300) maps to board (750, 450) at 1280x720 fit, hitting both whaletwin-layer and under-box.
        s_stacked.pointer_down(500.0, 300.0, 0, false, false, false);
        s_stacked.pointer_move(580.0, 350.0, false, false);
        s_stacked.pointer_up(580.0, 350.0, true);
        assert_eq!(s_stacked.doc.selected_ids, vec!["under-box"]);
        let under_after = s_stacked
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "under-box")
            .expect("under-box")
            .center;
        let twin_after = s_stacked
            .doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "whaletwin-layer")
            .expect("whaletwin-layer")
            .center;
        assert_ne!(under_after, under_before);
        assert_eq!(twin_after, twin_before);
    }

    #[test]
    fn active_twin_settings_and_axis_helper_cover_standalone_and_embedded() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.axis_helper = false;
        twin.scene_settings.light3d.mode = TwinLight3dMode::On;
        doc.active_board.twin_scene_doc = Some(twin);

        let s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        assert!(s.active_twin_settings().is_some());
        assert!(s.active_light3d_state(false));
        let hud = s.hud_3d_state().expect("3d editor hud");
        assert!(!hud.show_axis_helper);
        assert_eq!(
            s.hud_3d_layout()
                .hit_test(s.hud_3d_layout().persp_rect.center()),
            None
        );

        let mut emb_doc = embedded_board_doc(false, true);
        let mut emb_twin = digitaltwin_scene::TwinSceneDocument::default();
        emb_twin.scene_settings.light3d.mode = TwinLight3dMode::AutoByPerformance;
        if let Some(layer) = emb_doc
            .active_board
            .layers
            .iter_mut()
            .find(|l| l.id == "whaletwin-layer")
            && let Some(inner) = layer.twin_scene.as_deref_mut()
        {
            inner.twin_scene_doc = Some(emb_twin);
        }
        let mut s_emb =
            TwinSurfaceState::new(emb_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s_emb.sync_viewport_size(1280.0, 720.0);
        assert!(s_emb.active_twin_settings().is_some());
        assert!(!s_emb.active_light3d_state(false));
        assert!(s_emb.active_light3d_state(true));
    }

    #[test]
    fn multi_camera_modes_step_projection_avatar_and_events_through_surface() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.main_camera_id = Some("cam-ortho".to_owned());
        twin.cameras = vec![
            digitaltwin_scene::TwinCameraDef {
                id: "cam-ortho".to_owned(),
                name: "Ortho".to_owned(),
                kind: TwinCameraKind::ArcRotate,
                ortho: true,
                ortho_width: Some(32.0),
                z_distance: [1.5, 4200.0],
                screen_offset: [0.1, 0.0],
                ..digitaltwin_scene::TwinCameraDef::default()
            },
            digitaltwin_scene::TwinCameraDef {
                id: "cam-tp".to_owned(),
                name: "ThirdPerson".to_owned(),
                kind: TwinCameraKind::ThirdPerson,
                preset_avatar: Some("救护车(第3人称)".to_owned()),
                speed: 8.0,
                ..digitaltwin_scene::TwinCameraDef::default()
            },
            digitaltwin_scene::TwinCameraDef {
                id: "cam-fps".to_owned(),
                name: "FPS".to_owned(),
                kind: TwinCameraKind::Fps,
                speed: 6.0,
                pose: CameraPose {
                    position: [0.0, 1.53, 6.0],
                    target: [0.0, 1.53, 0.0],
                },
                collision: Some(digitaltwin_scene::TwinCameraCollision {
                    enabled: true,
                    size: [0.8, 1.8, 0.8],
                    gravity: true,
                    jump: true,
                    lock_pointer: true,
                }),
                ..digitaltwin_scene::TwinCameraDef::default()
            },
        ];
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        let proj = s.active_projection_params([1280.0, 720.0]);
        assert!(proj.is_ortho);
        assert!((proj.ortho_width - 32.0).abs() < 1e-4);
        assert!((proj.far - 4200.0).abs() < 1e-3);
        assert_eq!(proj.screen_offset, [0.1, 0.0]);
        assert!(s.active_avatar_rig().is_none());

        s.set_active_camera("cam-tp")
            .expect("switch to third person");
        s.key_down("KeyW", false, false, false);
        s.step_camera_frame(0.1, [1280.0, 720.0]);
        s.key_up("KeyW");
        let av = s.active_avatar_rig().expect("third person rig active");
        assert_eq!(av.kind, digitaltwin_scene::ThirdPersonAvatarKind::Ambulance);
        assert!(av.speed_mps > 0.0);

        s.set_active_camera("cam-fps").expect("switch to fps");
        assert!(s.active_avatar_rig().is_none());
        let start_y = s.doc.active_board.camera.position[1];
        s.key_down("Space", false, false, false);
        s.key_down("KeyW", false, false, false);
        s.step_camera_frame(0.05, [1280.0, 720.0]);
        assert!(s.doc.active_board.camera.position[1] > start_y);
        assert!(s.doc.active_board.camera.position[2] < 6.0);
    }

    #[test]
    fn update_document_preserves_navigated_camera_and_initial_preset() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Preview;
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.main_camera_id = Some("cam-main".to_owned());
        let preset_pose = CameraPose {
            position: [-6.0, 4.0, -8.0],
            target: [0.0, 1.0, 0.0],
        };
        twin.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-main".to_owned(),
            initial_preset_id: Some("p-init".to_owned()),
            pose: doc.active_board.camera,
            presets: vec![digitaltwin_scene::TwinCameraPresetView {
                id: "p-init".to_owned(),
                name: "Init".to_owned(),
                position: preset_pose.position,
                target: preset_pose.target,
                duration_sec: 0.4,
                fov: Some(28.0),
                rotation_deg: None,
            }],
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s =
            TwinSurfaceState::new(doc.clone(), FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        assert_eq!(s.doc.active_board.camera, preset_pose);

        // Second update_document with unchanged doc must preserve initial_preset_id pose.
        s.update_document(
            doc.clone(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert_eq!(s.doc.active_board.camera, preset_pose);

        // User drags camera, then update_document fires -> must NOT snap back to board_pose.
        s.pointer_down(100.0, 100.0, 0, false, false, false);
        s.pointer_move(220.0, 120.0, false, false);
        s.pointer_up(220.0, 120.0, true);
        s.step_camera_frame(0.05, [1280.0, 720.0]);
        let navigated_pose = s.doc.active_board.camera;
        assert_ne!(navigated_pose, preset_pose);

        s.update_document(
            doc,
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert_eq!(s.doc.active_board.camera, navigated_pose);
    }

    #[test]
    fn fps_drag_and_pointer_lock_look_rotate_target_in_place() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Preview;
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.main_camera_id = Some("cam-fps".to_owned());
        let initial_fps_pose = CameraPose {
            position: [0.0, 1.6, 4.0],
            target: [0.0, 1.6, -6.0],
        };
        doc.active_board.camera = initial_fps_pose;
        twin.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-fps".to_owned(),
            kind: TwinCameraKind::Fps,
            pose: initial_fps_pose,
            collision: Some(digitaltwin_scene::TwinCameraCollision {
                enabled: false,
                size: [0.8, 1.8, 0.8],
                gravity: false,
                jump: false,
                lock_pointer: true,
            }),
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        assert_eq!(s.doc.active_board.camera, initial_fps_pose);

        // 1. Unlocked Orbit3D drag rotates target in place without moving eye position.
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_move(740.0, 340.0, false, false);
        s.pointer_up(740.0, 340.0, true);
        assert_eq!(
            s.doc.active_board.camera.position,
            initial_fps_pose.position
        );
        assert!(s.doc.active_board.camera.target[0] > 0.5);

        // 2. Real browser pointer lock (pointer_move_delta) rotates target in place & emits CameraChanged.
        let target_before_delta = s.doc.active_board.camera.target;
        s.outgoing_events.clear();
        s.set_pointer_lock(true);
        s.pointer_move_delta(60.0, -25.0);
        s.step_camera_frame(0.016, [1280.0, 720.0]);
        assert_eq!(
            s.doc.active_board.camera.position,
            initial_fps_pose.position
        );
        assert_ne!(s.doc.active_board.camera.target, target_before_delta);
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { .. })),
            "pointer_move_delta + step_camera_frame must emit CameraChanged"
        );

        // 3. Synthetic pointer_locked + pointer_move without button held rotates target in place.
        let target_before_synth = s.doc.active_board.camera.target;
        s.outgoing_events.clear();
        s.pointer_move(640.0, 360.0, false, false);
        s.pointer_move(720.0, 350.0, false, false);
        s.step_camera_frame(0.016, [1280.0, 720.0]);
        assert_eq!(
            s.doc.active_board.camera.position,
            initial_fps_pose.position
        );
        assert_ne!(s.doc.active_board.camera.target, target_before_synth);
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { .. })),
            "synthetic pointer_locked pointer_move must emit CameraChanged"
        );
    }

    #[test]
    fn fly_to_camera_preset_retains_custom_fov_after_settle_on_surface() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.main_camera_id = Some("cam-arc".to_owned());
        twin.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-arc".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            fov: 45.0,
            wheel_fov: false,
            initial_preset_id: None,
            presets: vec![digitaltwin_scene::TwinCameraPresetView {
                id: "preset-1".to_owned(),
                name: "Zoom".to_owned(),
                position: [-14.0, 12.0, -10.0],
                target: [0.0, 1.0, 0.0],
                duration_sec: 0.4,
                fov: Some(25.0),
                rotation_deg: None,
            }],
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.fly_to_camera_preset("cam-arc", "preset-1", Some(0.4))
            .expect("fly_to_camera_preset");
        for _ in 0..4 {
            s.step_camera_frame(0.15, [1280.0, 720.0]);
        }
        assert!(s.camera_solver.transition.is_none());
        let proj = s.active_projection_params([1280.0, 720.0]);
        assert!(
            (proj.fov_deg - 25.0).abs() < 1e-4,
            "preset fov 25.0 must persist after settle, got {}",
            proj.fov_deg
        );
    }

    #[test]
    fn sync_node_world_bounds_updates_pick_3d_v2_node_with_monomer_hit() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.nodes.push(TwinSceneNode {
            id: "tiles-node".into(),
            kind: digitaltwin_scene::TwinNodeKind::Tiles3d,
            position: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            selectable: true,
            visible: true,
            payload: Some(TwinNodePayload::Tiles3d {
                tileset_url: "/kits/assets/tileset.json".into(),
                lon_offset: 0.0,
                lat_offset: 0.0,
                height_offset: 0.0,
                opacity: 1.0,
                exposure: 1.0,
                independent_lighting: false,
                env_intensity: 1.0,
                sun_intensity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                value: 1.0,
                saturation: 1.0,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                image_roughness: 0.5,
                cache_mb: 64,
                color_rules: Vec::new(),
                monomers: vec![digitaltwin_scene::TwinMonomerZone {
                    id: "mono-bldg-1".into(),
                    name: "Bldg 1".into(),
                    polygon: vec![
                        [8.0, 0.0, 8.0],
                        [12.0, 0.0, 8.0],
                        [12.0, 0.0, 12.0],
                        [8.0, 0.0, 12.0],
                    ],
                    ..digitaltwin_scene::TwinMonomerZone::default()
                }],
            }),
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let rev_before = s.scene_revision;

        // Before bounds sync, ray at x=10, z=10 misses the default 1x1x1 placeholder at origin.
        assert!(
            s.pick_3d_v2_node([10.0, 20.0, 10.0], [0.0, -1.0, 0.0])
                .is_none()
        );

        let mut bounds = super::HashMap::new();
        bounds.insert(
            "tiles-node".to_owned(),
            NodeWorldBounds {
                center: [10.0, 2.0, 10.0],
                size: [8.0, 4.0, 8.0],
            },
        );
        s.sync_node_world_bounds(bounds);
        assert_eq!(
            s.scene_revision, rev_before,
            "sync_node_world_bounds must not bump scene_revision"
        );

        let hit = s
            .pick_3d_v2_node([10.0, 20.0, 10.0], [0.0, -1.0, 0.0])
            .expect("ray hits synced world bounds");
        assert_eq!(hit.0, "tiles-node");
        assert_eq!(hit.3.as_deref(), Some("mono-bldg-1"));
    }

    #[test]
    fn hydrate_kits_and_update_kit_populates_scene3d_kit_and_bumps_revision() {
        use digitaltwin_kits::{KitKind, KitOptValue, KitPiece3d, KitScene3d, KitVisual};
        use std::collections::BTreeMap;

        let mut doc = sample_doc(SceneView::Board);
        doc.active_board.layers = vec![LayerNode {
            id: "kit-scene3d".into(),
            name: "3D Kit".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("kit:kit-scene3d".into()),
            center: [0.0, 0.0, 0.0],
            size: [600.0, 400.0, 1.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                should_load: true,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }];

        let initial_kit = KitVisual {
            kind: KitKind::Scene3D,
            scene3d: Some(KitScene3d {
                widget_type: "cityBuilder".into(),
                base_assets_url: None,
                options: BTreeMap::new(),
                pieces: vec![KitPiece3d {
                    uid: Some("p-1".into()),
                    name: Some("Box1".into()),
                    piece_type: "spotLight".into(),
                    options: BTreeMap::from([("intensity".into(), KitOptValue::Float(2.0))]),
                    states_options: BTreeMap::new(),
                    pieces: Vec::new(),
                }],
            }),
            ..KitVisual::default()
        };

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.kits.insert("kit-scene3d".to_owned(), initial_kit);
        s.hydrate_kits_and_embedded_solvers(true);
        let hydrated = s.doc.active_board.layers[0]
            .twin_scene
            .as_ref()
            .and_then(|board| board.twin_scene_doc.as_ref())
            .expect("Scene3D kit hydrated into layer.twin_scene.twin_scene_doc");
        assert!(!hydrated.nodes.is_empty());

        let rev_before = s.scene_revision;
        let updated_kit = KitVisual {
            kind: KitKind::Scene3D,
            scene3d: Some(KitScene3d::default()),
            ..KitVisual::default()
        };
        assert!(s.update_kit("kit-scene3d", updated_kit));
        assert!(s.scene_revision > rev_before);
    }

    #[test]
    fn pointer_leave_in_scene_view_clears_hover_and_emits_leave_with_monomer_id() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Preview;
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.scene_hovered_node_id = Some("tiles-1".into());
        s.scene_hovered_monomer_id = Some("mono-1".into());

        s.pointer_leave();

        assert_eq!(s.scene_hovered_node_id, None);
        assert_eq!(s.scene_hovered_monomer_id, None);
        assert!(s.outgoing_events.iter().any(|ev| matches!(
            ev,
            CanvasEvent::ObjectHoverLeave {
                layer_id,
                node_id,
                monomer_id: Some(mono),
            } if layer_id.is_empty() && node_id == "tiles-1" && mono == "mono-1"
        )));
    }

    #[test]
    fn monomer_hover_localizes_geodetic_polygon_and_respects_listen_hover() {
        use digitaltwin_scene::TwinWorldOriginSettings;

        let mut doc = sample_doc(SceneView::Scene);
        let origin_lon = 120.0_f64;
        let origin_lat = 30.0_f64;
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.world_origin = TwinWorldOriginSettings {
            lon: origin_lon,
            lat: origin_lat,
            alt: 0.0,
            ..TwinWorldOriginSettings::default()
        };
        let d_lon = 0.0005_f64;
        let d_lat = 0.0005_f64;
        twin.nodes.push(TwinSceneNode {
            id: "tiles-geo".into(),
            kind: digitaltwin_scene::TwinNodeKind::Tiles3d,
            position: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            selectable: true,
            visible: true,
            payload: Some(TwinNodePayload::Tiles3d {
                tileset_url: "/kits/assets/tileset.json".into(),
                lon_offset: 0.0,
                lat_offset: 0.0,
                height_offset: 0.0,
                opacity: 1.0,
                exposure: 1.0,
                independent_lighting: false,
                env_intensity: 1.0,
                sun_intensity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                value: 1.0,
                saturation: 1.0,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                image_roughness: 0.5,
                cache_mb: 64,
                color_rules: Vec::new(),
                monomers: vec![
                    digitaltwin_scene::TwinMonomerZone {
                        id: "mono-no-hover".into(),
                        name: "NoHover".into(),
                        listen_hover: false,
                        polygon: vec![
                            [origin_lon - d_lon, origin_lat - d_lat, 0.0],
                            [origin_lon + d_lon, origin_lat - d_lat, 0.0],
                            [origin_lon + d_lon, origin_lat + d_lat, 0.0],
                            [origin_lon - d_lon, origin_lat + d_lat, 0.0],
                        ],
                        ..digitaltwin_scene::TwinMonomerZone::default()
                    },
                    digitaltwin_scene::TwinMonomerZone {
                        id: "mono-hover".into(),
                        name: "Hoverable".into(),
                        listen_hover: true,
                        polygon: vec![
                            [origin_lon - d_lon, origin_lat - d_lat, 0.0],
                            [origin_lon + d_lon, origin_lat - d_lat, 0.0],
                            [origin_lon + d_lon, origin_lat + d_lat, 0.0],
                            [origin_lon - d_lon, origin_lat + d_lat, 0.0],
                        ],
                        ..digitaltwin_scene::TwinMonomerZone::default()
                    },
                ],
            }),
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut bounds = super::HashMap::new();
        bounds.insert(
            "tiles-geo".into(),
            NodeWorldBounds {
                center: [0.0, 2.0, 0.0],
                size: [200.0, 10.0, 200.0],
            },
        );
        s.sync_node_world_bounds(bounds);

        // Hover filtering skips `mono-no-hover` (`listen_hover: false`) and returns `mono-hover`.
        let hover_hit = s
            .pick_3d_v2_node_filtered([0.0, 20.0, 0.0], [0.0, -1.0, 0.0], true)
            .expect("hover hit");
        assert_eq!(hover_hit.3.as_deref(), Some("mono-hover"));
    }

    #[test]
    fn imperative_marker_select_deselect_focus_and_node_state_work_for_scene_and_embedded() {
        use digitaltwin_scene::{TwinMarkerItem, TwinMarkerState};

        let mut twin_scene = digitaltwin_scene::TwinSceneDocument::default();
        twin_scene.cameras.push(TwinCameraDef {
            id: "cam-main".into(),
            pose: CameraPose {
                position: [0.0, 10.0, 20.0],
                target: [0.0, 0.0, 0.0],
            },
            ..Default::default()
        });
        twin_scene.nodes.push(TwinSceneNode {
            id: "mk-cluster".into(),
            kind: TwinNodeKind::Marker,
            position: [5.0, 0.0, 0.0],
            payload: Some(TwinNodePayload::Marker {
                marker_key: "mk".into(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: digitaltwin_scene::TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: false,
                lod_distance: 5000.0,
                states: vec![TwinMarkerState {
                    state_id: "normal".into(),
                    ..Default::default()
                }],
                items: vec![
                    TwinMarkerItem {
                        key: "m1".into(),
                        name: "M1".into(),
                        position: [1.0, 0.0, 0.0],
                        state_id: "normal".into(),
                        ..Default::default()
                    },
                    TwinMarkerItem {
                        key: "m2".into(),
                        name: "M2".into(),
                        position: [2.0, 0.0, 0.0],
                        state_id: "normal".into(),
                        ..Default::default()
                    },
                ],
            }),
            ..Default::default()
        });
        let mut prim = TwinSceneNode {
            id: "prim-1".into(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            ..Default::default()
        };
        prim.extra_props
            .insert("state:alarm:visible".into(), TwinPropValue::Bool(false));
        prim.extra_props.insert(
            "state:alarm:color".into(),
            TwinPropValue::Str("#ff0000".into()),
        );
        twin_scene.nodes.push(prim);

        // 1. Standalone SceneView::Scene
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.twin_scene_doc = Some(twin_scene.clone());
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        state.viewport_size = [1280.0, 720.0];

        state.select_marker("", "m1").expect("select m1");
        assert_eq!(
            state.selected_markers.get("mk-cluster").map(Vec::as_slice),
            Some(&["m1".to_owned()][..])
        );
        // Single-select replaces m1 with m2 and emits MarkerDeselected + MarkerSelected
        state.select_marker("", "m2").expect("select m2");
        assert_eq!(
            state.selected_markers.get("mk-cluster").map(Vec::as_slice),
            Some(&["m2".to_owned()][..])
        );
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerDeselected { node_id, marker_id, .. }
            if node_id == "mk-cluster" && marker_id == "m1"
        )));
        assert!(state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerSelected { node_id, marker_id, .. }
            if node_id == "mk-cluster" && marker_id == "m2"
        )));

        state.deselect_marker("", "m2").expect("deselect m2");
        assert!(!state.selected_markers.contains_key("mk-cluster"));

        state
            .focus_marker_view("", "m2", 0.5)
            .expect("focus marker m2");
        let fly = state.camera_solver.transition.as_ref().expect("fly_to");
        assert_eq!(fly.target_pose.target, [7.0, 0.0, 0.0]);

        state
            .switch_node_state("", "mk-cluster::m2", "alarm")
            .expect("switch marker item state");
        state
            .switch_node_state("", "prim-1", "alarm")
            .expect("switch primitive state");
        let updated_doc = state
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .expect("twin doc");
        let prim_after = updated_doc
            .nodes
            .iter()
            .find(|n| n.id == "prim-1")
            .expect("prim-1");
        assert!(!prim_after.visible);
        assert_eq!(
            prim_after.extra_props.get("color"),
            Some(&TwinPropValue::Str("#ff0000".into()))
        );

        // 2. Embedded SceneView::Board
        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.active_board.layers.push(LayerNode {
            id: "emb-twin".into(),
            name: "Embedded Twin".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Media,
            preset_id: Some("3d-whaletwin".into()),
            center: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 0.0],
            color: [0.2, 0.4, 0.6],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: Some(Box::new(BoardLayerStack {
                id: "emb-twin-board".into(),
                name: "Embedded".into(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [0.0, 10.0, 20.0],
                    target: [0.0, 0.0, 0.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_scene),
            })),
            node_ext: None,
        });
        let mut emb_state =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        emb_state.viewport_size = [1280.0, 720.0];

        emb_state
            .select_marker("emb-twin", "m1")
            .expect("embedded select_marker");
        assert!(emb_state.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::MarkerSelected { layer_id, marker_id, .. }
            if layer_id == "emb-twin" && marker_id == "m1"
        )));
        emb_state
            .focus_marker_view("emb-twin", "m1", 0.4)
            .expect("embedded focus_marker_view");
        let emb_fly = emb_state
            .embedded_solvers
            .get("emb-twin")
            .and_then(|s| s.transition.as_ref())
            .expect("embedded fly_to");
        assert_eq!(emb_fly.target_pose.target, [6.0, 0.0, 0.0]);

        // 3. Input validation: reject empty marker_id and unknown non-empty slot_id
        assert!(
            state.select_marker("", "").is_err(),
            "empty marker_id must fail in select_marker"
        );
        assert!(
            state.focus_marker_view("", "", 0.5).is_err(),
            "empty marker_id must fail in focus_marker_view"
        );
        assert!(
            state.select_marker("nonexistent-slot-id", "m2").is_err(),
            "unknown slot_id must fail in SceneView::Scene select_marker"
        );
        assert!(
            state.deselect_marker("nonexistent-slot-id", "").is_err(),
            "unknown slot_id must fail in SceneView::Scene deselect_marker"
        );
        assert!(
            state
                .switch_node_state("nonexistent-slot-id", "prim-1", "alarm")
                .is_err(),
            "unknown slot_id must fail in SceneView::Scene switch_node_state"
        );
        assert!(
            emb_state.select_marker("unknown-emb-slot", "m1").is_err(),
            "unknown slot_id must fail in SceneView::Board select_marker"
        );
        assert!(
            emb_state.deselect_marker("unknown-emb-slot", "").is_err(),
            "unknown slot_id must fail in SceneView::Board deselect_marker"
        );
        assert!(
            emb_state
                .switch_node_state("unknown-emb-slot", "prim-1", "alarm")
                .is_err(),
            "unknown slot_id must fail in SceneView::Board switch_node_state"
        );
        // Valid node_id as slot_id still succeeds, and deselect_marker(valid_slot, "") clears selection
        state
            .select_marker("mk-cluster", "m2")
            .expect("valid marker node_id as slot_id");
        state
            .deselect_marker("mk-cluster", "")
            .expect("clear markers for valid marker node_id");
        assert!(!state.selected_markers.contains_key("mk-cluster"));
        emb_state
            .deselect_marker("emb-twin", "")
            .expect("clear markers for valid embedded board");
        assert!(emb_state.selected_markers.is_empty());
    }

    #[test]
    fn embedded_and_scene_picking_skips_paired_cuboids_and_animation_helpers() {
        let mut twin_doc = digitaltwin_scene::TwinSceneDocument::default();
        let mut grp = TwinSceneNode {
            id: "node-grp".into(),
            name: "主楼".into(),
            kind: TwinNodeKind::TransformGroup,
            position: [0.0, 0.0, 0.0],
            selectable: true,
            visible: true,
            ..TwinSceneNode::default()
        };
        grp.extra_props
            .insert("sourceLayerId".into(), TwinPropValue::Str("obj-grp".into()));

        let mut floor1 = TwinSceneNode {
            id: "node-floor-1".into(),
            name: "主楼>1F".into(),
            parent_id: Some("node-grp".into()),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 0.5, 0.0],
            scale: [2.0, 1.0, 2.0],
            selectable: true,
            visible: true,
            ..TwinSceneNode::default()
        };
        floor1.extra_props.insert(
            "sourceLayerId".into(),
            TwinPropValue::Str("obj-floor-1".into()),
        );

        let mut anim_helper = TwinSceneNode {
            id: "node-layer-anim".into(),
            name: "分层建筑动画".into(),
            kind: TwinNodeKind::LayerAnimation,
            position: [0.0, 0.5, 0.0],
            scale: [3.0, 3.0, 3.0],
            selectable: true,
            visible: true,
            ..TwinSceneNode::default()
        };
        anim_helper.extra_props.insert(
            "sourceLayerId".into(),
            TwinPropValue::Str("obj-layer-anim".into()),
        );

        twin_doc.nodes.extend([grp, floor1, anim_helper]);

        let make_layer = |id: &str, center: [f32; 3], size: [f32; 3]| LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: None,
            center,
            size,
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let twin_board = BoardLayerStack {
            id: "emb".into(),
            name: "Emb".into(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![
                make_layer("obj-grp", [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]),
                make_layer("obj-floor-1", [0.0, 0.5, 0.0], [2.0, 1.0, 2.0]),
                make_layer("obj-layer-anim", [0.0, 0.5, 0.0], [3.0, 3.0, 3.0]),
                make_layer("legacy-park-tower", [5.0, 1.0, 0.0], [2.0, 2.0, 2.0]),
            ],
            twin_scene_doc: Some(twin_doc.clone()),
        };

        let bounds = super::HashMap::from([(
            "node-floor-1".to_owned(),
            NodeWorldBounds {
                center: [0.0, 0.5, 0.0],
                size: [2.0, 1.0, 2.0],
            },
        )]);

        // Ray straight down through [0, 0.5, 0] must hit real floor `node-floor-1`,
        // not `obj-floor-1`, `obj-layer-anim`, `node-layer-anim`, or `node-grp`.
        let hit = TwinSurfaceState::pick_embedded_object_with_bounds(
            &twin_board,
            &bounds,
            [0.0, 5.0, 0.0],
            [0.0, -1.0, 0.0],
            false,
        )
        .expect("should hit floor1");
        assert_eq!(hit.0, "node-floor-1");

        // Unpaired legacy layer at [5, 1, 0] remains pickable.
        let legacy_hit = TwinSurfaceState::pick_embedded_object_with_bounds(
            &twin_board,
            &bounds,
            [5.0, 5.0, 0.0],
            [0.0, -1.0, 0.0],
            false,
        )
        .expect("should hit unpaired legacy layer");
        assert_eq!(legacy_hit.0, "legacy-park-tower");

        // Standalone SceneView::Scene picking also skips animation helper and unbounded TransformGroup.
        let mut scene_doc = sample_doc(SceneView::Scene);
        scene_doc.active_board.twin_scene_doc = Some(twin_doc);
        let mut s =
            TwinSurfaceState::new(scene_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_node_world_bounds(bounds);
        let scene_hit = s
            .pick_3d_v2_node([0.0, 5.0, 0.0], [0.0, -1.0, 0.0])
            .expect("should hit floor1 in SceneView::Scene");
        assert_eq!(scene_hit.0, "node-floor-1");
    }

    #[test]
    fn monomer_ray_plane_fallback_picks_when_camera_inside_oversized_aabb_and_left_click_persists_selection()
     {
        let mut twin_doc = digitaltwin_scene::TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "tiles-1".into(),
            kind: TwinNodeKind::Tiles3d,
            position: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            selectable: true,
            visible: true,
            payload: Some(TwinNodePayload::Tiles3d {
                tileset_url: "/mock/tileset.json".into(),
                lon_offset: 0.0,
                lat_offset: 0.0,
                height_offset: 0.0,
                opacity: 1.0,
                exposure: 1.0,
                independent_lighting: false,
                env_intensity: 1.0,
                sun_intensity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                value: 1.0,
                saturation: 1.0,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                image_roughness: 0.5,
                cache_mb: 64,
                color_rules: Vec::new(),
                monomers: vec![digitaltwin_scene::TwinMonomerZone {
                    id: "mono-center".into(),
                    name: "Center".into(),
                    listen_hover: false,
                    polygon: vec![
                        [-10.0, 0.0, -10.0],
                        [10.0, 0.0, -10.0],
                        [10.0, 0.0, 10.0],
                        [-10.0, 0.0, 10.0],
                    ],
                    ..digitaltwin_scene::TwinMonomerZone::default()
                }],
            }),
            ..TwinSceneNode::default()
        });

        let mut emb_board = BoardLayerStack {
            id: "emb-board".into(),
            name: "Embedded".into(),
            view: SceneView::Scene,
            camera: CameraPose {
                position: [11.0, 8.5, 13.0],
                target: [0.0, 0.5, 0.0],
            },
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(twin_doc),
        };
        let bounds = super::HashMap::from([(
            "tiles-1".to_owned(),
            NodeWorldBounds {
                center: [0.0, 0.0, 0.0],
                size: [500.0, 160.0, 500.0],
            },
        )]);

        // Camera [11, 8.5, 13] is inside the 500x500x160 AABB (ray_aabb_intersect returns t_min=0.0).
        let dir = Vec3::new(-11.0, -8.0, -13.0).normalize().to_array();
        let hit = TwinSurfaceState::pick_embedded_object_with_bounds(
            &emb_board,
            &bounds,
            [11.0, 8.5, 13.0],
            dir,
            false,
        )
        .expect("monomer ray-plane fallback must hit inside oversized AABB");
        assert_eq!(hit.0, "tiles-1");
        assert_eq!(hit.3.as_deref(), Some("mono-center"));
        assert!(
            hit.2 > 1.0,
            "plane hit distance must be positive, got {}",
            hit.2
        );

        // Hover-only skips listen_hover=false monomer.
        let hover_hit = TwinSurfaceState::pick_embedded_object_with_bounds(
            &emb_board,
            &bounds,
            [11.0, 8.5, 13.0],
            dir,
            true,
        )
        .expect("tiles node still hits");
        assert_eq!(hover_hit.3, None);

        // EmbeddedOrbit3D left-click in Preview uses hover_only=false and persists selected_monomer_id.
        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.mode = RenderMode::Preview;
        board_doc.active_board.layers.clear();
        emb_board.layers.clear();
        board_doc.active_board.layers.push(LayerNode {
            id: "wt-1".into(),
            name: "WhaleTwin".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Media,
            preset_id: Some("3d-whaletwin".into()),
            center: [0.0, 0.0, 0.0],
            size: [16.0, 1.0, 9.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                should_load: true,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: Some(Box::new(emb_board)),
            node_ext: None,
        });
        let mut s =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.sync_node_world_bounds(bounds);
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.embedded.selected_node_id.as_deref(), Some("tiles-1"));
        assert_eq!(
            s.embedded.selected_monomer_id.as_deref(),
            Some("mono-center")
        );
    }

    #[test]
    fn stationary_right_click_clears_selection_triggers_fx_reset_and_pan_sets_dirty_draw() {
        // 1. EmbeddedPan3D in Preview Board
        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.mode = RenderMode::Preview;
        board_doc.active_board.layers.clear();
        board_doc.active_board.layers.push(LayerNode {
            id: "wt-pan".into(),
            name: "WhaleTwin".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Media,
            preset_id: Some("3d-whaletwin".into()),
            center: [0.0, 0.0, 0.0],
            size: [16.0, 1.0, 9.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                should_load: true,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: Some(Box::new(BoardLayerStack {
                id: "emb-pan".into(),
                name: "Emb".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(digitaltwin_scene::TwinSceneDocument::default()),
            })),
            node_ext: None,
        });
        let mut s =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        // EmbeddedPan3D pointer_move sets dirty_draw = true and updates camera pose without bumping scene_revision.
        s.dirty_draw = false;
        let rev_before_pan = s.scene_revision;
        s.pointer_down(640.0, 360.0, 2, false, false, false);
        let pose_before_pan = s
            .embedded_solvers
            .get("wt-pan")
            .expect("embedded solver")
            .pose;
        s.dirty_draw = false;
        s.pointer_move(740.0, 360.0, false, false);
        assert!(s.dirty_draw);
        assert_eq!(s.scene_revision, rev_before_pan);
        let pose_after_pan = s
            .embedded_solvers
            .get("wt-pan")
            .expect("embedded solver")
            .pose;
        assert_ne!(pose_after_pan, pose_before_pan);
        s.pointer_up(740.0, 360.0, true);

        // Stationary right-click clears embedded selection, pushes (2, None), sets dirty_draw, without despawn bump.
        s.embedded.selected_node_id = Some("floor-1".into());
        s.embedded.selected_monomer_id = Some("mono-1".into());
        s.pending_fx_clicks.clear();
        s.dirty_draw = false;
        let rev_before_reset = s.scene_revision;
        s.pointer_down(640.0, 360.0, 2, false, false, false);
        s.dirty_draw = false;
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.embedded.selected_node_id, None);
        assert_eq!(s.embedded.selected_monomer_id, None);
        assert!(s.dirty_draw);
        assert_eq!(s.scene_revision, rev_before_reset);
        assert_eq!(s.pending_fx_clicks, vec![(2, None)]);

        // 2. Pan3D in SceneView::Scene Preview
        let mut scene_doc = sample_doc(SceneView::Scene);
        scene_doc.mode = RenderMode::Preview;
        let mut ss =
            TwinSurfaceState::new(scene_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        ss.sync_viewport_size(1280.0, 720.0);
        ss.scene_selected_node_id = Some("floor-1".into());
        ss.scene_selected_monomer_id = Some("mono-1".into());
        ss.dirty_draw = false;
        let scene_rev_before = ss.scene_revision;
        ss.pointer_down(640.0, 360.0, 2, false, false, false);
        ss.dirty_draw = false;
        ss.pointer_up(640.0, 360.0, true);
        assert_eq!(ss.scene_selected_node_id, None);
        assert_eq!(ss.scene_selected_monomer_id, None);
        assert!(ss.dirty_draw);
        assert_eq!(ss.scene_revision, scene_rev_before);
        assert_eq!(ss.pending_fx_clicks, vec![(2, None)]);
    }

    #[test]
    fn switch_node_state_on_legacy_board_layer_applies_node_ext_color_opacity_and_restores_default()
    {
        use std::collections::BTreeMap;

        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.layers.clear();
        let mut ext = TwinNodeExt::default();
        ext.extra_props.insert(
            "state:state-1:color".to_owned(),
            TwinPropValue::Str("#00ffaa".to_owned()),
        );
        ext.extra_props.insert(
            "state:state-1:opacity".to_owned(),
            TwinPropValue::Float(0.45),
        );
        ext.extra_props.insert(
            "state:state-1:visible".to_owned(),
            TwinPropValue::Bool(true),
        );
        ext.extra_props.insert(
            "state:state-1:materialId".to_owned(),
            TwinPropValue::Str("mat-neon".to_owned()),
        );
        ext.extra_props.insert(
            "state:state-hidden:visible".to_owned(),
            TwinPropValue::Bool(false),
        );

        doc.active_board.layers.push(LayerNode {
            id: "办公塔楼 A".into(),
            name: "办公塔楼 A".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-building".into()),
            center: [-2.8, 1.6, -1.1],
            size: [1.25, 3.2, 1.4],
            color: [0.2, 0.66, 0.91],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: Some(Box::new(ext)),
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.dirty_draw = false;
        let rev0 = s.scene_revision;

        s.switch_node_state("", "办公塔楼 A", "state-1")
            .expect("switch to state-1");
        assert!(s.dirty_draw);
        assert!(s.scene_revision > rev0);
        let layer_s1 = &s.doc.active_board.layers[0];
        assert!(!layer_s1.hidden);
        assert!((layer_s1.color[0] - 0.0).abs() < 1e-3);
        assert!((layer_s1.color[1] - 1.0).abs() < 1e-3);
        assert!((layer_s1.color[2] - (170.0 / 255.0)).abs() < 1e-2);
        assert!((layer_s1.style.opacity - 0.45).abs() < 1e-4);
        assert_eq!(
            layer_s1
                .node_ext
                .as_ref()
                .and_then(|e| e.material_id.as_deref()),
            Some("mat-neon")
        );

        // Switching to state-hidden hides layer and resets color/opacity from __base:* snapshot.
        s.switch_node_state("", "办公塔楼 A", "state-hidden")
            .expect("switch to state-hidden");
        let layer_s2 = &s.doc.active_board.layers[0];
        assert!(layer_s2.hidden);
        assert!((layer_s2.color[0] - 0.2).abs() < 1e-4);

        // Switching back to "default" restores original base color, opacity, visibility, and materialId.
        s.switch_node_state("", "办公塔楼 A", "default")
            .expect("restore default");
        let layer_def = &s.doc.active_board.layers[0];
        assert!(!layer_def.hidden);
        assert!((layer_def.color[0] - 0.2).abs() < 1e-4);
        assert!((layer_def.color[1] - 0.66).abs() < 1e-4);
        assert!((layer_def.color[2] - 0.91).abs() < 1e-4);
        assert!((layer_def.style.opacity - 1.0).abs() < 1e-4);
        assert_eq!(
            layer_def
                .node_ext
                .as_ref()
                .and_then(|e| e.material_id.as_deref()),
            None
        );
        let _ = BTreeMap::<String, TwinPropValue>::new();
    }

    #[test]
    fn embedded_dolly_and_step_camera_frame_do_not_bump_scene_revision() {
        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.mode = RenderMode::Preview;
        board_doc.active_board.layers.clear();
        board_doc.active_board.layers.push(LayerNode {
            id: "wt-dolly".into(),
            name: "WhaleTwin".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Media,
            preset_id: Some("3d-whaletwin".into()),
            center: [0.0, 0.0, 0.0],
            size: [16.0, 1.0, 9.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                should_load: true,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: Some(Box::new(BoardLayerStack {
                id: "emb-dolly".into(),
                name: "Emb".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(digitaltwin_scene::TwinSceneDocument {
                    cameras: vec![digitaltwin_scene::TwinCameraDef::default()],
                    ..digitaltwin_scene::TwinSceneDocument::default()
                }),
            })),
            node_ext: None,
        });
        let mut s =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        let rev0 = s.scene_revision;
        let pose0 = s
            .find_embedded_board("wt-dolly")
            .expect("embedded board")
            .camera;
        s.dirty_draw = false;
        s.wheel(640.0, 360.0, 0.0, -850.0, false, false);
        assert!(s.dirty_draw);
        assert_eq!(s.scene_revision, rev0);

        // Decaying zoom inertia across frames must update camera pose and dirty_draw without bumping scene_revision.
        for _ in 0..10 {
            s.dirty_draw = false;
            s.step_camera_frame(0.016, [1280.0, 720.0]);
            assert!(s.dirty_draw);
            assert_eq!(s.scene_revision, rev0);
        }
        let pose1 = s
            .find_embedded_board("wt-dolly")
            .expect("embedded board")
            .camera;
        assert_ne!(pose1, pose0);
    }

    #[test]
    fn preview_click_selection_and_deselection_preserve_scene_revision_and_push_fx_clicks() {
        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.mode = RenderMode::Preview;
        board_doc.active_board.layers.clear();
        let mut twin_scene = digitaltwin_scene::TwinSceneDocument::default();
        twin_scene.nodes.push(TwinSceneNode {
            id: "assembly-1".into(),
            kind: TwinNodeKind::GltfModel,
            selectable: true,
            visible: true,
            ..TwinSceneNode::default()
        });
        board_doc.active_board.layers.push(LayerNode {
            id: "wt-fx".into(),
            name: "WhaleTwin".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Media,
            preset_id: Some("3d-whaletwin".into()),
            center: [0.0, 0.0, 0.0],
            size: [16.0, 1.0, 9.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                should_load: true,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: Some(Box::new(BoardLayerStack {
                id: "emb-fx".into(),
                name: "Emb".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_scene),
            })),
            node_ext: None,
        });

        let mut s =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let mut bounds = super::HashMap::new();
        bounds.insert(
            "assembly-1".to_owned(),
            NodeWorldBounds {
                center: [0.0, 0.7, 0.0],
                size: [4.0, 4.0, 4.0],
            },
        );
        s.sync_node_world_bounds(bounds);

        let rev0 = s.scene_revision;
        s.dirty_draw = false;
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.scene_revision, rev0);
        assert!(s.dirty_draw);
        assert_eq!(s.embedded.selected_node_id.as_deref(), Some("assembly-1"));
        assert_eq!(
            s.pending_fx_clicks,
            vec![(0, Some("assembly-1".to_owned()))]
        );

        s.pending_fx_clicks.clear();
        s.dirty_draw = false;
        s.pointer_down(640.0, 360.0, 2, false, false, false);
        s.pointer_up(640.0, 360.0, true);
        assert_eq!(s.scene_revision, rev0);
        assert!(s.dirty_draw);
        assert_eq!(s.embedded.selected_node_id, None);
        assert_eq!(s.pending_fx_clicks, vec![(2, None)]);
    }

    #[test]
    fn editor_stationary_click_over_gizmo_forwards_pending_fx_click() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        doc.selected_ids = vec!["bldg-root".to_owned()];
        doc.active_board.camera = CameraPose {
            position: [12.0, 9.0, 14.0],
            target: [0.0, 0.5, 0.0],
        };
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.nodes.push(TwinSceneNode {
            id: "bldg-root".into(),
            name: "楼栋".into(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: true,
            position: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            children: vec!["floor-2".into()],
            ..TwinSceneNode::default()
        });
        twin.nodes.push(TwinSceneNode {
            id: "floor-2".into(),
            name: "楼层2".into(),
            parent_id: Some("bldg-root".into()),
            kind: TwinNodeKind::Primitive,
            visible: true,
            selectable: true,
            position: [0.0, 1.6, 0.0],
            scale: [5.0, 0.8, 4.0],
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 0.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let mut bounds = super::HashMap::new();
        bounds.insert(
            "floor-2".to_owned(),
            NodeWorldBounds {
                center: [0.0, 1.6, 0.0],
                size: [5.0, 0.8, 4.0],
            },
        );
        s.sync_node_world_bounds(bounds);

        // Locate a screen point directly on the Y-axis gizmo handle overlapping `floor-2`.
        let (sel_id, frame) = s
            .active_gizmo_frame()
            .expect("selected TransformGroup must expose active gizmo frame");
        assert_eq!(sel_id, "bldg-root");
        let active_proj = s.active_projection_params(s.viewport_size);
        let gizmo_pt = (0..200)
            .map(|i| [640.0, 360.0 - i as f32 * 0.5])
            .find(|&pt| {
                hit_test_gizmo(
                    pt,
                    frame,
                    s.gizmo_mode,
                    s.doc.active_board.camera,
                    &active_proj,
                    s.viewport_size,
                ) == Some(GizmoHandle::AxisY)
                    && s.viewport_ray(pt[0], pt[1])
                        .and_then(|(ro, rd)| s.pick_3d_v2_node(ro, rd))
                        .is_some_and(|(nid, ..)| nid == "floor-2")
            })
            .expect("expected Y-axis gizmo handle point overlapping floor-2");

        // Stationary left-click on the gizmo handle must forward FX click to `floor-2`
        // without committing a transform drag.
        s.outgoing_events.clear();
        s.pending_fx_clicks.clear();
        s.pointer_down(gizmo_pt[0], gizmo_pt[1], 0, false, false, false);
        assert!(
            matches!(s.gesture, Some(Gesture::Gizmo3D { moved: false, .. })),
            "pointer_down on gizmo handle should enter Gizmo3D gesture"
        );
        s.pointer_up(gizmo_pt[0], gizmo_pt[1], true);
        assert_eq!(
            s.pending_fx_clicks,
            vec![(0, Some("floor-2".to_owned()))],
            "stationary click over gizmo handle must still forward FX click to picked v2 node"
        );
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::LayerTransformCommitted { .. })),
            "stationary click over gizmo must not emit LayerTransformCommitted"
        );

        // Right-click must still emit FX reset `(2, None)`.
        s.pending_fx_clicks.clear();
        s.pointer_down(gizmo_pt[0], gizmo_pt[1], 2, false, false, false);
        s.pointer_up(gizmo_pt[0], gizmo_pt[1], true);
        assert_eq!(s.pending_fx_clicks, vec![(2, None)]);

        // Sub-threshold pointer jitter (1.0px < 2.0px) on gizmo handle still counts as stationary FX click.
        s.outgoing_events.clear();
        s.pending_fx_clicks.clear();
        s.pointer_down(gizmo_pt[0], gizmo_pt[1], 0, false, false, false);
        s.pointer_move(gizmo_pt[0] + 1.0, gizmo_pt[1], false, false);
        s.pointer_up(gizmo_pt[0] + 1.0, gizmo_pt[1], true);
        assert_eq!(
            s.pending_fx_clicks,
            vec![(0, Some("floor-2".to_owned()))],
            "1px sub-threshold jitter over gizmo handle must still forward FX click"
        );
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::LayerTransformCommitted { .. })),
            "1px sub-threshold jitter must not emit LayerTransformCommitted"
        );

        // Click on a gizmo handle segment extending over empty sky (X-axis tip) must NOT hit `floor-2` or `bldg-root`.
        let sky_gizmo_pt = (1..260)
            .map(|i| [640.0 + i as f32 * 0.5, 360.0])
            .find(|&pt| {
                let hit = hit_test_gizmo(
                    pt,
                    frame,
                    s.gizmo_mode,
                    s.doc.active_board.camera,
                    &active_proj,
                    s.viewport_size,
                );
                let no_mesh = s
                    .viewport_ray(pt[0], pt[1])
                    .and_then(|(ro, rd)| s.pick_3d_v2_node(ro, rd))
                    .is_none();
                hit.is_some() && no_mesh
            });
        if let Some(sky_gizmo_pt) = sky_gizmo_pt {
            s.pending_fx_clicks.clear();
            s.pointer_down(sky_gizmo_pt[0], sky_gizmo_pt[1], 0, false, false, false);
            s.pointer_up(sky_gizmo_pt[0], sky_gizmo_pt[1], true);
            assert!(
                !s.pending_fx_clicks
                    .iter()
                    .any(|(_, id)| matches!(id.as_deref(), Some("floor-2" | "bldg-root"))),
                "stationary click on gizmo handle over empty sky must not toggle building/floor FX: {:?}",
                s.pending_fx_clicks
            );
        }

        // Above-threshold drag (12px >= 2.0px) on gizmo handle commits transform and suppresses FX click.
        s.outgoing_events.clear();
        s.pending_fx_clicks.clear();
        s.pointer_down(gizmo_pt[0], gizmo_pt[1], 0, false, false, false);
        s.pointer_move(gizmo_pt[0], gizmo_pt[1] - 12.0, false, false);
        s.pointer_up(gizmo_pt[0], gizmo_pt[1] - 12.0, true);
        assert!(
            s.pending_fx_clicks.is_empty(),
            "above-threshold gizmo drag must NOT forward pending_fx_clicks"
        );
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::LayerTransformCommitted { .. })),
            "above-threshold gizmo drag must emit LayerTransformCommitted"
        );
    }

    #[test]
    fn surface_start_walk_patrol_activates_camera_and_loops() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-arc".into(),
            kind: TwinCameraKind::ArcRotate,
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        twin.cameras.push(digitaltwin_scene::TwinCameraDef {
            id: "cam-walk".into(),
            kind: TwinCameraKind::Walk,
            speed: 5.0,
            walk_path: vec![[0.0, 1.8, 0.0], [10.0, 1.8, 0.0]],
            ..digitaltwin_scene::TwinCameraDef::default()
        });
        twin.scene_settings.main_camera_id = Some("cam-arc".into());
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.dirty_draw = false;

        s.start_walk_patrol("cam-walk", true);
        assert!(s.dirty_draw);
        assert_eq!(s.active_camera_id.as_deref(), Some("cam-walk"));
        assert_eq!(
            s.camera_solver.active_camera_id.as_deref(),
            Some("cam-walk")
        );

        let rev_before_step = s.scene_revision;
        for _ in 0..30 {
            s.step_camera_frame(0.1, [1280.0, 720.0]);
        }
        assert_eq!(s.scene_revision, rev_before_step);
        assert!(s.dirty_draw);
    }

    #[test]
    fn switch_node_state_on_twin_doc_primitive_restores_default_color_and_visibility() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        let mut prim = TwinSceneNode {
            id: "box-1".into(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            ..TwinSceneNode::default()
        };
        prim.extra_props.insert(
            "state:state-1:color".into(),
            TwinPropValue::Str("#22c55e".into()),
        );
        twin.nodes.push(prim);
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.switch_node_state("", "box-1", "state-1")
            .expect("switch to state-1");
        let n1 = &s
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .expect("doc")
            .nodes[0];
        assert_eq!(
            n1.extra_props.get("color"),
            Some(&TwinPropValue::Str("#22c55e".into()))
        );

        s.switch_node_state("", "box-1", "默认状态")
            .expect("restore default");
        let n_def = &s
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .expect("doc")
            .nodes[0];
        assert!(n_def.visible);
        assert!(!n_def.extra_props.contains_key("color"));
    }

    #[test]
    fn embedded_and_scene_published_clicks_set_clicked_this_frame_and_resolve_empty_items_marker() {
        let mut twin_scene = digitaltwin_scene::TwinSceneDocument::default();
        twin_scene.nodes.push(TwinSceneNode {
            id: "marker-b1".into(),
            name: "B1 研发中心标记".into(),
            kind: TwinNodeKind::Marker,
            position: [2.5, 2.2, 0.2],
            visible: true,
            selectable: true,
            payload: Some(TwinNodePayload::Marker {
                marker_key: "marker-b1".into(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: digitaltwin_scene::TwinAutoSelectMode::None,
                carousel_interval_sec: 5.0,
                disable_lighting: false,
                self_lit: true,
                lod_distance: 5000.0,
                states: Vec::new(),
                items: Vec::new(),
            }),
            ..TwinSceneNode::default()
        });

        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.mode = RenderMode::Published;
        let (emb_center, emb_size) = board_rect_to_world(
            Rect2D::new(0.0, 0.0, 1920.0, 1080.0),
            0.0,
            0.1,
            board_doc.active_board.settings.width_px,
            board_doc.active_board.settings.height_px,
        );
        board_doc.active_board.layers.push(LayerNode {
            id: "whaletwin-main".into(),
            name: "Embedded Twin".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-whaletwin".into()),
            center: emb_center,
            size: emb_size,
            color: [0.2, 0.4, 0.6],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                mouse_through: false,
                should_load: true,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: Some(Box::new(BoardLayerStack {
                id: "emb-board".into(),
                name: "Embedded".into(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [12.0, 9.0, 14.0],
                    target: [0.0, 0.7, 0.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_scene.clone()),
            })),
            node_ext: None,
        });

        let mut emb_state =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        emb_state.sync_viewport_size(1440.0, 900.0);

        // `resolve_marker_target` resolves node ID `"marker-b1"` when `items` is empty.
        emb_state
            .focus_marker_view("", "marker-b1", 0.4)
            .expect("focus_marker_view resolves empty-items marker-b1");
        let fly = emb_state
            .embedded_solvers
            .get("whaletwin-main")
            .and_then(|s| s.transition.as_ref())
            .expect("embedded fly-to transition");
        assert_eq!(fly.target_pose.target, [2.5, 2.2, 0.2]);

        emb_state
            .select_marker("", "marker-b1")
            .expect("select_marker resolves empty-items marker-b1");
        assert_eq!(
            emb_state
                .selected_markers
                .get("marker-b1")
                .map(Vec::as_slice),
            Some(&["marker-b1-default".to_owned()][..])
        );

        // Short click on EmbeddedOrbit3D sets clicked_this_frame = true.
        emb_state.clicked_this_frame = false;
        emb_state.dirty_draw = false;
        emb_state.pointer_down(720.0, 450.0, 0, false, false, false);
        assert!(
            matches!(emb_state.gesture, Some(Gesture::EmbeddedOrbit3D { .. })),
            "expected pointer_down to enter EmbeddedOrbit3D"
        );
        emb_state.pointer_up(720.0, 450.0, true);
        assert!(emb_state.clicked_this_frame);
        assert!(emb_state.dirty_draw);
        assert_eq!(emb_state.pointer_pos, Some([720.0, 450.0]));

        // Orbit drag on EmbeddedOrbit3D does NOT set clicked_this_frame.
        emb_state.clicked_this_frame = false;
        emb_state.pointer_down(720.0, 450.0, 0, false, false, false);
        assert!(
            matches!(emb_state.gesture, Some(Gesture::EmbeddedOrbit3D { .. })),
            "expected pointer_down to enter EmbeddedOrbit3D"
        );
        emb_state.pointer_move(760.0, 450.0, false, false);
        emb_state.pointer_up(760.0, 450.0, true);
        assert!(!emb_state.clicked_this_frame);

        // Standalone SceneView::Scene in Published mode sets clicked_this_frame on short click only.
        let mut scene_doc = sample_doc(SceneView::Scene);
        scene_doc.mode = RenderMode::Published;
        scene_doc.active_board.twin_scene_doc = Some(twin_scene);
        let mut scene_state =
            TwinSurfaceState::new(scene_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        scene_state.sync_viewport_size(1280.0, 720.0);
        scene_state.clicked_this_frame = false;
        scene_state.pointer_down(640.0, 360.0, 0, false, false, false);
        scene_state.pointer_up(640.0, 360.0, true);
        assert!(scene_state.clicked_this_frame);

        scene_state.clicked_this_frame = false;
        scene_state.pointer_down(640.0, 360.0, 0, false, false, false);
        scene_state.pointer_move(680.0, 360.0, false, false);
        scene_state.pointer_up(680.0, 360.0, true);
        assert!(!scene_state.clicked_this_frame);
    }

    #[test]
    fn editor_mode_picks_tiles3d_monomer_and_sets_clicked_this_frame_without_cuboids() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        doc.active_board.layers.clear();
        doc.active_board.camera = CameraPose {
            position: [0.0, 12.0, 12.0],
            target: [0.0, 0.0, 0.0],
        };

        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.nodes.push(TwinSceneNode {
            id: "tiles3d-1".into(),
            name: "倾斜摄影建筑".into(),
            kind: TwinNodeKind::Tiles3d,
            position: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            selectable: true,
            visible: true,
            payload: Some(TwinNodePayload::Tiles3d {
                tileset_url: "/kits/assets/tileset.json".into(),
                lon_offset: 0.0,
                lat_offset: 0.0,
                height_offset: 0.0,
                opacity: 1.0,
                exposure: 1.0,
                independent_lighting: false,
                env_intensity: 1.0,
                sun_intensity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                value: 1.0,
                saturation: 1.0,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                image_roughness: 0.5,
                cache_mb: 64,
                color_rules: Vec::new(),
                monomers: vec![digitaltwin_scene::TwinMonomerZone {
                    id: "mono-bldg-1".into(),
                    name: "单体化楼栋A".into(),
                    polygon: vec![
                        [-4.0, 0.0, -4.0],
                        [4.0, 0.0, -4.0],
                        [4.0, 0.0, 4.0],
                        [-4.0, 0.0, 4.0],
                    ],
                    ..digitaltwin_scene::TwinMonomerZone::default()
                }],
            }),
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let mut bounds = super::HashMap::new();
        bounds.insert(
            "tiles3d-1".to_owned(),
            NodeWorldBounds {
                center: [0.0, 0.5, 0.0],
                size: [10.0, 2.0, 10.0],
            },
        );
        s.sync_node_world_bounds(bounds);

        // Short click at viewport center hits tiles3d-1 / mono-bldg-1 in Editor mode.
        s.outgoing_events.clear();
        s.clicked_this_frame = false;
        s.pointer_down(640.0, 360.0, 0, false, false, false);
        s.pointer_up(640.0, 360.0, true);

        assert!(s.clicked_this_frame);
        assert_eq!(s.pointer_pos, Some([640.0, 360.0]));
        assert_eq!(s.scene_selected_node_id.as_deref(), Some("tiles3d-1"));
        assert_eq!(s.scene_selected_monomer_id.as_deref(), Some("mono-bldg-1"));
        assert_eq!(s.doc.selected_ids, vec!["tiles3d-1"]);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectClicked {
                node_id,
                monomer_id: Some(mono),
                ..
            } if node_id == "tiles3d-1" && mono == "mono-bldg-1"
        )));
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerSelected {
                node_id: Some(nid),
                ids,
                ..
            } if nid == "tiles3d-1" && ids == &vec!["tiles3d-1".to_owned()]
        )));

        // Clicking empty bottom-right corner clears scene_selected_node_id & scene_selected_monomer_id.
        s.outgoing_events.clear();
        s.pointer_down(1260.0, 700.0, 0, false, false, false);
        s.pointer_up(1260.0, 700.0, true);
        assert_eq!(s.scene_selected_node_id, None);
        assert_eq!(s.scene_selected_monomer_id, None);
        assert!(s.doc.selected_ids.is_empty());
    }

    #[test]
    fn non_selectable_ground_allows_camera_orbit_in_3d_scene() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera = CameraPose {
            position: [0.0, 35.0, 95.0],
            target: [0.0, 0.0, 0.0],
        };
        doc.active_board.layers = vec![LayerNode {
            id: "layer-ground-default".into(),
            name: "平面".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: Some("3d-ground".into()),
            center: [0.0, 0.0, 0.0],
            size: [1000.0, 0.02, 1000.0],
            color: [0.7, 0.7, 0.7],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }];
        let mut extra = std::collections::BTreeMap::new();
        extra.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("layer-ground-default".to_owned()),
        );
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![TwinSceneNode {
                id: "node-ground-default".into(),
                name: "平面".into(),
                kind: TwinNodeKind::Primitive,
                visible: true,
                selectable: false,
                extra_props: extra,
                ..TwinSceneNode::default()
            }],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        // 1. Clicking on the 1000x1000 ground must NOT select it when selectable == false.
        s.pointer_down(640.0, 460.0, 0, false, false, false);
        s.pointer_up(640.0, 460.0, true);
        assert!(s.doc.selected_ids.is_empty());

        // 2. Left-dragging on the ground orbits the 3D camera smoothly instead of moving the ground.
        let initial_pos = s.doc.active_board.camera.position;
        s.outgoing_events.clear();
        s.pointer_down(640.0, 460.0, 0, false, false, false);
        s.pointer_move(780.0, 400.0, false, false);
        s.pointer_up(780.0, 400.0, true);
        assert_ne!(s.doc.active_board.camera.position, initial_pos);
        assert_eq!(s.doc.active_board.layers[0].center, [0.0, 0.0, 0.0]);
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { commit: true, .. }))
        );
    }

    #[test]
    fn gizmo_3_axis_rotate_and_translate_sync_paired_twin_node() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera = CameraPose {
            position: [0.0, 12.0, 28.0],
            target: [0.0, 0.5, 0.0],
        };
        let mut extra = std::collections::BTreeMap::new();
        extra.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("unlocked".to_owned()),
        );
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![TwinSceneNode {
                id: "node-unlocked".into(),
                name: "立方体".into(),
                kind: TwinNodeKind::Primitive,
                visible: true,
                selectable: true,
                position: doc.active_board.layers[0].center,
                rotation_deg: [0.0, 0.0, 0.0],
                extra_props: extra,
                ..TwinSceneNode::default()
            }],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.doc.selected_ids = vec!["unlocked".into()];
        s.set_gizmo_mode(GizmoMode::Rotate);

        // Even from front camera [0, 12, 28] where X-ring is viewed edge-on, RotateX drags cleanly!
        let (_, frame) = s.active_gizmo_frame().unwrap();
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let ring_x = frame.ring_points(0);
        let px0 =
            crate::gizmo::project_world_point(ring_x[6], cam, &proj, s.viewport_size).unwrap();
        s.pointer_down(px0[0], px0[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::RotateX));
        s.pointer_move(px0[0], px0[1] + 45.0, false, false);
        s.pointer_up(px0[0], px0[1] + 45.0, true);

        let paired_rot = s.doc.active_board.twin_scene_doc.as_ref().unwrap().nodes[0].rotation_deg;
        assert!(paired_rot[0].abs() > 10.0);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerTransformCommitted {
                rotation_euler: Some(euler),
                ..
            } if euler[0].abs() > 10.0
        )));

        // Translate AxisX also syncs paired TwinSceneNode.position!
        s.set_gizmo_mode(GizmoMode::Translate);
        let (_, frame_t) = s.active_gizmo_frame().unwrap();
        let tip_x =
            crate::gizmo::project_world_point(frame_t.positive_tip(0), cam, &proj, s.viewport_size)
                .unwrap();
        let orig_x = s.doc.active_board.layers[0].center[0];
        s.pointer_down(tip_x[0], tip_x[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::AxisX));
        s.pointer_move(tip_x[0] + 60.0, tip_x[1], false, false);
        s.pointer_up(tip_x[0] + 60.0, tip_x[1], true);

        let layer_pos = s.doc.active_board.layers[0].center;
        let node_pos = s.doc.active_board.twin_scene_doc.as_ref().unwrap().nodes[0].position;
        assert!(layer_pos[0] > orig_x + 0.2);
        assert_eq!(node_pos, layer_pos);
    }

    #[test]
    fn apply_carousel_focus_flies_camera_to_group_centroid_in_scene_view() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "g1-a".into(),
                    kind: TwinNodeKind::Primitive,
                    position: [10.0, 0.0, 0.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "g1-b".into(),
                    kind: TwinNodeKind::Primitive,
                    position: [14.0, 2.0, 4.0],
                    ..TwinSceneNode::default()
                },
            ],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_node_world_bounds(super::HashMap::from([
            (
                "g1-a".to_owned(),
                NodeWorldBounds {
                    center: [10.0, 0.0, 0.0],
                    size: [2.0, 2.0, 2.0],
                },
            ),
            (
                "g1-b".to_owned(),
                NodeWorldBounds {
                    center: [14.0, 2.0, 4.0],
                    size: [2.0, 2.0, 2.0],
                },
            ),
        ]));

        assert!(s.apply_carousel_focus(&["g1-a".to_owned(), "g1-b".to_owned()], 0.8));
        let tr = s
            .camera_solver
            .transition
            .as_ref()
            .expect("carousel fly-to transition started");
        assert!((tr.target_pose.target[0] - 12.0).abs() < 1e-3);
        assert!((tr.target_pose.target[1] - 1.0).abs() < 1e-3);
        assert!((tr.target_pose.target[2] - 2.0).abs() < 1e-3);
        assert!(s.fly_to.is_some());

        // Zero-duration focus snaps immediately and emits CameraChanged.
        assert!(s.apply_carousel_focus(&["g1-a".to_owned()], 0.0));
        assert!((s.doc.active_board.camera.target[0] - 10.0).abs() < 1e-3);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::CameraChanged {
                target,
                commit: true,
                ..
            } if (target[0] - 10.0).abs() < 1e-3
        )));
    }

    #[test]
    fn focus_marker_view_falls_back_to_non_marker_scene_node() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![TwinSceneNode {
                id: "box-1".into(),
                name: "仓储方块".into(),
                kind: TwinNodeKind::Primitive,
                position: [24.0, 4.0, -12.0],
                scale: [6.0, 4.0, 6.0],
                ..TwinSceneNode::default()
            }],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        assert!(s.focus_marker_view("", "box-1", 0.8).is_ok());
        let tr = s
            .camera_solver
            .transition
            .as_ref()
            .expect("node focus fly-to transition started");
        assert!((tr.target_pose.target[0] - 24.0).abs() < 1e-3);
        assert!((tr.target_pose.target[1] - 4.0).abs() < 1e-3);
        assert!((tr.target_pose.target[2] + 12.0).abs() < 1e-3);
        assert!(s.fly_to.is_some());
        assert!(s.select_marker("", "box-1").is_err());
    }

    #[test]
    fn frame_selected_and_focus_marker_view_frame_map3d_subtree_bounds() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.layers.clear();
        doc.active_board.camera.position = [-0.4, 26.4, -34.9];
        doc.active_board.camera.target = [0.0, 0.0, -16.5];
        doc.selected_ids = vec!["layer-map-xj".to_owned()];

        let mut root_props = std::collections::BTreeMap::new();
        root_props.insert("isMap3d".to_owned(), TwinPropValue::Bool(true));
        root_props.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("layer-map-xj".to_owned()),
        );
        let mut child_props = std::collections::BTreeMap::new();
        child_props.insert("isMap3dChild".to_owned(), TwinPropValue::Bool(true));
        child_props.insert("isMap3dMesh".to_owned(), TwinPropValue::Bool(true));

        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "map-root".into(),
                    name: "新疆维吾尔自治区".into(),
                    kind: TwinNodeKind::GltfModel,
                    position: [0.0, 0.0, 0.0],
                    scale: [1.0, 8.0, -1.0],
                    rotation_deg: [0.0, 180.0, 0.0],
                    extra_props: root_props,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "mesh-urumqi".into(),
                    name: "乌鲁木齐市".into(),
                    parent_id: Some("map-root".into()),
                    kind: TwinNodeKind::Primitive,
                    position: [0.0, 0.0, 0.0],
                    extra_props: child_props.clone(),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "mesh-kashgar".into(),
                    name: "喀什地区".into(),
                    parent_id: Some("map-root".into()),
                    kind: TwinNodeKind::Primitive,
                    position: [0.0, 0.0, 0.0],
                    extra_props: child_props,
                    ..TwinSceneNode::default()
                },
            ],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_node_world_bounds(super::HashMap::from([
            (
                "map-root".to_owned(),
                NodeWorldBounds {
                    center: [0.0, 0.0, 0.0],
                    size: [1.0, 1.0, 1.0],
                },
            ),
            (
                "mesh-urumqi".to_owned(),
                NodeWorldBounds {
                    center: [1.5, 0.3, -1.0],
                    size: [1.0, 0.6, 1.0],
                },
            ),
            (
                "mesh-kashgar".to_owned(),
                NodeWorldBounds {
                    center: [-2.5, 0.3, 1.0],
                    size: [2.0, 0.6, 2.0],
                },
            ),
        ]));

        // 1. Pressing `F` (`frame_selected`) frames the union of descendant meshes ([-3.5..2.0], [-1.5..2.0]).
        s.frame_selected();
        let cam = s.doc.active_board.camera;
        assert!(
            (cam.target[0] - (-0.75)).abs() < 1e-2,
            "expected union X center -0.75, got {}",
            cam.target[0]
        );
        assert!(
            (cam.target[2] - 0.25).abs() < 1e-2,
            "expected union Z center 0.25, got {}",
            cam.target[2]
        );
        assert!(
            cam.position[1] > cam.target[1],
            "bird's-eye camera above map"
        );
        assert!(
            cam.position[2] > cam.target[2],
            "north-up south camera offset"
        );

        // 2. Focusing on leaf mesh `乌鲁木齐市` via `focus_marker_view` zooms directly onto Urumqi's bounds.
        s.doc.active_board.camera.position = [0.0, 45.0, 45.0];
        s.doc.active_board.camera.target = [0.0, 0.0, 0.0];
        s.focus_marker_view("", "mesh-urumqi", 0.45)
            .expect("focus_marker_view on map3d leaf mesh");
        let tr = s
            .camera_solver
            .transition
            .as_ref()
            .expect("fly-to transition started");
        assert!((tr.target_pose.target[0] - 1.5).abs() < 1e-2);
        assert!((tr.target_pose.target[2] + 1.0).abs() < 1e-2);
        let focus_dist = Vec3::from_array(tr.target_pose.position)
            .distance(Vec3::from_array(tr.target_pose.target));
        assert!(
            focus_dist < 6.0,
            "leaf mesh focus must zoom in instead of staying at 45m, got {focus_dist}"
        );
    }

    #[test]
    fn pick_3d_node_at_respects_include_non_selectable_and_skips_helpers() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.layers.clear();
        doc.active_board.camera.position = [0.0, 20.0, 20.0];
        doc.active_board.camera.target = [0.0, 0.0, 0.0];
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "ground-plane".into(),
                    name: "平面".into(),
                    kind: TwinNodeKind::Primitive,
                    selectable: false,
                    position: [0.0, 0.0, 0.0],
                    payload: Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Plane,
                        radius: 0.5,
                        hemisphere_ratio: 1.0,
                        width: 1000.0,
                        height: 0.1,
                        depth: 1000.0,
                        subdivisions: 1,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                        skip_shallow_water: false,
                        use_vertex_colors: false,
                        alpha_index: 0,
                        reflection_thickness: 0.0,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: false,
                        clipping_target_id: None,
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "spot-helper".into(),
                    name: "聚光灯".into(),
                    kind: TwinNodeKind::SpotLight,
                    selectable: true,
                    position: [0.0, 2.0, 0.0],
                    scale: [4.0, 4.0, 4.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "ao-helper".into(),
                    name: "AO".into(),
                    kind: TwinNodeKind::Primitive,
                    selectable: true,
                    position: [0.0, 1.5, 0.0],
                    scale: [4.0, 4.0, 4.0],
                    extra_props: std::collections::BTreeMap::from([(
                        "kitPieceType".to_owned(),
                        TwinPropValue::Str("ao-region".to_owned()),
                    )]),
                    ..TwinSceneNode::default()
                },
            ],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let cx = 640.0;
        let cy = 360.0;
        assert_eq!(s.pick_3d_node_at(cx, cy, false), None);
        assert_eq!(
            s.pick_3d_node_at(cx, cy, true).as_deref(),
            Some("ground-plane")
        );
    }

    #[test]
    fn pick_3d_node_at_skips_hidden_paired_ground_and_hits_unpaired_cuboids() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera.position = [0.0, 20.0, 20.0];
        doc.active_board.camera.target = [0.0, 0.0, 0.0];
        doc.active_board.layers = vec![LayerNode {
            id: "layer-ground-default".into(),
            name: "平面".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: Some("3d-ground".into()),
            center: [0.0, 0.0, 0.0],
            size: [1000.0, 0.02, 1000.0],
            color: [0.7, 0.7, 0.7],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }];
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![TwinSceneNode {
                id: "node-ground-default".into(),
                name: "平面".into(),
                kind: TwinNodeKind::Primitive,
                visible: false,
                selectable: false,
                position: [0.0, 0.0, 0.0],
                extra_props: std::collections::BTreeMap::from([(
                    "sourceLayerId".to_owned(),
                    TwinPropValue::Str("layer-ground-default".to_owned()),
                )]),
                payload: Some(TwinNodePayload::Primitive {
                    shape: TwinPrimitiveShape::Plane,
                    radius: 0.5,
                    hemisphere_ratio: 1.0,
                    width: 1000.0,
                    height: 0.02,
                    depth: 1000.0,
                    subdivisions: 1,
                    polygon_points: Vec::new(),
                    use_independent_origin: false,
                    follow_path_rotation: false,
                    receive_decals: false,
                    face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                    skip_shallow_water: false,
                    use_vertex_colors: false,
                    alpha_index: 0,
                    reflection_thickness: 0.0,
                    vr_ground: false,
                    heat_distortion: false,
                    is_room: false,
                    clipping_target_id: None,
                }),
                ..TwinSceneNode::default()
            }],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let cx = 640.0;
        let cy = 360.0;
        // Paired hidden node must NOT be picked through its underlying LayerNode entry.
        assert_eq!(s.pick_3d_node_at(cx, cy, true), None);

        // Make paired ground visible and also add a closer unpaired legacy cuboid layer.
        if let Some(twin_doc) = s.doc.active_board.twin_scene_doc.as_mut() {
            twin_doc.nodes[0].visible = true;
        }
        assert_eq!(
            s.pick_3d_node_at(cx, cy, true).as_deref(),
            Some("node-ground-default")
        );

        s.doc.active_board.layers.push(LayerNode {
            id: "unpaired-box".into(),
            name: "旧立方体".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: [0.0, 1.0, 0.0],
            size: [4.0, 4.0, 4.0],
            color: [0.5, 0.6, 0.7],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });
        assert_eq!(
            s.pick_3d_node_at(cx, cy, true).as_deref(),
            Some("unpaired-box")
        );
    }

    #[test]
    fn editor_board_whaletwin_body_orbits_and_only_top_bar_moves_window() {
        let mut doc = embedded_board_doc(false, true);
        doc.mode = RenderMode::Editor;
        doc.active_board
            .layers
            .retain(|l| l.id == "whaletwin-layer");
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let transform = s.recompute_transform(false);

        let twin_layer = s.doc.active_board.layers[0].clone();
        let rect = layer_rect_on_board(&twin_layer, 1920.0, 1080.0);
        let vp_rect = transform.board_rect_to_viewport(rect);
        let cx = vp_rect.center_x();
        let cy = vp_rect.center_y();
        let orig_center = twin_layer.center;
        let orig_cam = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;

        // 1. Short click on body selects whaletwin without emitting runtime ObjectClicked or moving it.
        s.outgoing_events.clear();
        s.pointer_down(cx, cy, 0, false, false, false);
        s.pointer_up(cx, cy, true);
        assert_eq!(s.doc.selected_ids, vec!["whaletwin-layer"]);
        assert_eq!(s.doc.active_board.layers[0].center, orig_center);
        assert!(!s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectClicked { .. } | CanvasEvent::LayerTransformCommitted { .. }
        )));

        // 2. Left-drag on body orbits embedded 3D camera and leaves window center untouched.
        s.outgoing_events.clear();
        s.pointer_down(cx, cy, 0, false, false, false);
        assert!(matches!(s.gesture, Some(Gesture::EmbeddedOrbit3D { .. })));
        s.pointer_move(cx + 90.0, cy + 35.0, false, false);
        s.pointer_up(cx + 90.0, cy + 35.0, true);
        assert_eq!(s.doc.active_board.layers[0].center, orig_center);
        assert_ne!(
            s.find_embedded_board("whaletwin-layer")
                .expect("embedded")
                .camera
                .position,
            orig_cam.position
        );
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::LayerTransformCommitted { .. }))
        );

        // 3. Hovering and dragging the top drag bar moves the 3D window (`Move2D`).
        let bar_rect = digitaltwin_scene::whaletwin_drag_bar_rect_viewport(rect, transform);
        let bx = bar_rect.center_x() + 80.0; // avoid top-center resize handle (at center_x)
        let by = bar_rect.y + 4.0;
        s.pointer_move(bx, by, false, false);
        assert_eq!(
            s.overlay.hovered_drag_bar_id.as_deref(),
            Some("whaletwin-layer")
        );
        s.outgoing_events.clear();
        s.pointer_down(bx, by, 0, false, false, false);
        assert!(matches!(s.gesture, Some(Gesture::Move2D { .. })));
        s.pointer_move(bx + 60.0, by + 40.0, false, false);
        s.pointer_up(bx + 60.0, by + 40.0, true);
        assert_ne!(s.doc.active_board.layers[0].center, orig_center);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerTransformCommitted { id, .. } if id == "whaletwin-layer"
        )));

        // 4. Resize handle on selected whaletwin still triggers Resize2D.
        let updated_rect = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        let updated_vp = transform.board_rect_to_viewport(updated_rect);
        let orig_size = s.doc.active_board.layers[0].size;
        s.pointer_down(
            updated_vp.right(),
            updated_vp.bottom(),
            0,
            false,
            false,
            false,
        );
        assert!(matches!(s.gesture, Some(Gesture::Resize2D { .. })));
        s.pointer_move(
            updated_vp.right() - 40.0,
            updated_vp.bottom() - 25.0,
            false,
            false,
        );
        s.pointer_up(updated_vp.right() - 40.0, updated_vp.bottom() - 25.0, true);
        assert_ne!(s.doc.active_board.layers[0].size, orig_size);
    }

    #[test]
    fn editor_board_overlay_2d_wins_over_whaletwin_and_space_middle_wheel_rules_match_shanhaibi() {
        let mut doc = embedded_board_doc(false, true);
        doc.mode = RenderMode::Editor;
        doc.active_board
            .layers
            .retain(|l| l.id == "whaletwin-layer");
        let (bc, bs) = board_rect_to_world(
            Rect2D::new(700.0, 350.0, 400.0, 200.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        doc.active_board.layers.push(LayerNode {
            id: "top-2d-card".into(),
            name: "顶部卡片".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: bc,
            size: bs,
            color: [0.2, 0.6, 0.9],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let transform = s.recompute_transform(false);

        // 1. 2D layer stacked on top of whaletwin moves normally and does not orbit 3D.
        let top_vp = transform.board_rect_to_viewport(Rect2D::new(700.0, 350.0, 400.0, 200.0));
        let top_orig_center = s.doc.active_board.layers[1].center;
        let emb_cam_before = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;
        s.pointer_down(top_vp.center_x(), top_vp.center_y(), 0, false, false, false);
        assert!(matches!(s.gesture, Some(Gesture::Move2D { .. })));
        s.pointer_move(
            top_vp.center_x() + 50.0,
            top_vp.center_y() + 20.0,
            false,
            false,
        );
        s.pointer_up(top_vp.center_x() + 50.0, top_vp.center_y() + 20.0, true);
        assert_ne!(s.doc.active_board.layers[1].center, top_orig_center);
        assert_eq!(
            s.find_embedded_board("whaletwin-layer")
                .expect("embedded")
                .camera,
            emb_cam_before
        );

        // 2. Space + Left-drag pans 2D board even over whaletwin, and releasing Space mid-drag stops panning.
        let emb_vp = transform.board_rect_to_viewport(layer_rect_on_board(
            &s.doc.active_board.layers[0],
            1920.0,
            1080.0,
        ));
        let start_pan = s.doc.pan_offset;
        s.pointer_down(emb_vp.x + 40.0, emb_vp.y + 40.0, 0, false, false, true);
        assert!(matches!(s.gesture, Some(Gesture::PanCanvas { .. })));
        s.pointer_move(emb_vp.x + 100.0, emb_vp.y + 80.0, false, true);
        assert_eq!(s.doc.pan_offset, [start_pan[0] + 60.0, start_pan[1] + 40.0]);
        // Releasing Space mid-drag terminates PanCanvas immediately.
        s.pointer_move(emb_vp.x + 140.0, emb_vp.y + 110.0, false, false);
        assert!(s.gesture.is_none());
        assert_eq!(s.doc.pan_offset, [start_pan[0] + 60.0, start_pan[1] + 40.0]);
        s.pointer_up(emb_vp.x + 140.0, emb_vp.y + 110.0, true);
        s.doc.pan_offset = [0.0, 0.0];
        let _ = s.recompute_transform(true);

        // 3. Middle-drag on empty 2D board does NOT pan pan_offset; middle-drag on whaletwin pans 3D camera.
        s.pointer_down(10.0, 10.0, 1, false, false, false);
        assert!(s.gesture.is_none());
        s.pointer_move(80.0, 50.0, false, false);
        s.pointer_up(80.0, 50.0, true);
        assert_eq!(s.doc.pan_offset, [0.0, 0.0]);

        let cam_before_mid = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;
        s.pointer_down(emb_vp.x + 40.0, emb_vp.y + 40.0, 1, false, false, false);
        assert!(matches!(s.gesture, Some(Gesture::EmbeddedPan3D { .. })));
        s.pointer_move(emb_vp.x + 100.0, emb_vp.y + 65.0, false, false);
        s.pointer_up(emb_vp.x + 100.0, emb_vp.y + 65.0, true);
        assert_ne!(
            s.find_embedded_board("whaletwin-layer")
                .expect("embedded")
                .camera,
            cam_before_mid
        );
        assert_eq!(s.doc.pan_offset, [0.0, 0.0]);

        // 4. Plain wheel at Fit zoom (no overflow) on board does NOT change pan_offset;
        //    plain wheel over whaletwin dollies 3D camera; Ctrl+wheel zooms board;
        //    plain wheel at zoomed-in overflow scrolls overflowing axes.
        s.wheel(10.0, 10.0, 15.0, 80.0, false, false);
        assert_eq!(s.doc.pan_offset, [0.0, 0.0]);

        let cam_before_wheel = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;
        s.wheel(emb_vp.x + 40.0, emb_vp.y + 40.0, 0.0, -120.0, false, false);
        assert_ne!(
            s.find_embedded_board("whaletwin-layer")
                .expect("embedded")
                .camera,
            cam_before_wheel
        );
        assert_eq!(s.doc.pan_offset, [0.0, 0.0]);

        s.wheel(640.0, 360.0, 0.0, -120.0, true, false);
        assert!(matches!(s.doc.zoom, ZoomMode::Percent(_)));

        // Zoom to 200% and pan so (10, 10) sits in empty board margin outside whaletwin -> plain wheel scrolls pan_offset.
        s.doc.zoom = ZoomMode::Percent(200.0);
        s.doc.pan_offset = [1280.0, 720.0];
        let _ = s.recompute_transform(true);
        s.wheel(10.0, 10.0, 20.0, 50.0, false, false);
        assert_eq!(s.doc.pan_offset, [1260.0, 670.0]);
    }

    #[test]
    fn translate_mode_embedded_green_y_arc_rotates_and_commits_yaw() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.doc.selected_ids = vec!["unlocked".into()];
        s.set_gizmo_mode(GizmoMode::Translate);

        let (_, frame) = s.active_gizmo_frame().unwrap();
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let arc = frame.arc_points(1, crate::gizmo::TRANSLATE_ROTATE_Y_ARC_RATIO, 16, 0.04);
        let p0 = crate::gizmo::project_world_point(arc[4], cam, &proj, s.viewport_size).unwrap();
        let p1 = crate::gizmo::project_world_point(arc[12], cam, &proj, s.viewport_size).unwrap();

        s.outgoing_events.clear();
        s.pointer_down(p0[0], p0[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::RotateY));
        s.pointer_move(p1[0], p1[1], false, false);
        s.pointer_up(p1[0], p1[1], true);

        assert!(s.doc.active_board.layers[0].style.rotation_deg.abs() > 5.0);
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerTransformCommitted {
                rotation_deg: Some(deg),
                ..
            } if deg.abs() > 5.0
        )));
    }

    fn build_two_region_map3d_doc(mode: RenderMode) -> CanvasDocument {
        let mut root_props = BTreeMap::new();
        root_props.insert("isMap3d".into(), TwinPropValue::Bool(true));
        root_props.insert("show-children".into(), TwinPropValue::Bool(true));
        root_props.insert(
            "child-selection-exclusive".into(),
            TwinPropValue::Bool(true),
        );

        let mut region_grp_props = BTreeMap::new();
        region_grp_props.insert("isMap3dChild".into(), TwinPropValue::Bool(true));
        region_grp_props.insert("mapSubRegionName".into(), TwinPropValue::Str("新疆".into()));
        region_grp_props.insert(
            "child-selection-exclusive".into(),
            TwinPropValue::Bool(true),
        );

        let make_sub_group = |id: &str, name: &str, cx: f32, cz: f32| {
            let mut props = BTreeMap::new();
            props.insert("isMap3dChild".into(), TwinPropValue::Bool(true));
            props.insert(
                "kitPieceType".into(),
                TwinPropValue::Str("map3d-group".into()),
            );
            props.insert("mapSubRegionName".into(), TwinPropValue::Str(name.into()));
            props.insert(
                "mapRegionCentroid".into(),
                TwinPropValue::Vec3([cx, 0.0, cz]),
            );
            TwinSceneNode {
                id: id.into(),
                name: name.into(),
                parent_id: Some("grp-province".into()),
                kind: TwinNodeKind::TransformGroup,
                visible: true,
                selectable: false,
                position: [cx, 0.0, cz],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                extra_props: props,
                ..Default::default()
            }
        };

        let make_surface_mesh = |id: &str, parent_id: &str, name: &str| {
            let mut props = BTreeMap::new();
            props.insert("isMap3dChild".into(), TwinPropValue::Bool(true));
            props.insert("isMap3dMesh".into(), TwinPropValue::Bool(true));
            props.insert("mapMeshPart".into(), TwinPropValue::Str("surface".into()));
            props.insert("mapSubRegionName".into(), TwinPropValue::Str(name.into()));
            TwinSceneNode {
                id: id.into(),
                name: name.into(),
                parent_id: Some(parent_id.into()),
                kind: TwinNodeKind::Primitive,
                visible: true,
                selectable: false,
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                payload: Some(TwinNodePayload::Primitive {
                    shape: TwinPrimitiveShape::PolygonPlane,
                    radius: 1.0,
                    hemisphere_ratio: 1.0,
                    width: 1.0,
                    height: 0.068,
                    depth: 1.0,
                    subdivisions: 1,
                    polygon_points: vec![[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]],
                    use_independent_origin: false,
                    follow_path_rotation: false,
                    receive_decals: true,
                    face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                    skip_shallow_water: false,
                    use_vertex_colors: false,
                    alpha_index: 0,
                    reflection_thickness: 10.0,
                    vr_ground: false,
                    heat_distortion: false,
                    is_room: false,
                    clipping_target_id: None,
                }),
                extra_props: props,
                ..Default::default()
            }
        };

        let mut models_folder_props = BTreeMap::new();
        models_folder_props.insert("isBuiltinGroup".into(), TwinPropValue::Bool(true));
        models_folder_props.insert("folderRole".into(), TwinPropValue::Str("models".into()));

        let twin_doc = digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "group-models".into(),
                    name: "模型层".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: true,
                    selectable: true,
                    position: [0.0, 0.0, 0.0],
                    rotation_deg: [0.0, 0.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    extra_props: models_folder_props,
                    ..Default::default()
                },
                TwinSceneNode {
                    id: "map-root".into(),
                    name: "新疆维吾尔自治区".into(),
                    parent_id: Some("group-models".into()),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    selectable: false,
                    position: [0.0, 0.0, 0.0],
                    rotation_deg: [0.0, 180.0, 0.0],
                    scale: [1.0, 8.0, -1.0],
                    extra_props: root_props,
                    ..Default::default()
                },
                TwinSceneNode {
                    id: "grp-province".into(),
                    name: "新疆".into(),
                    parent_id: Some("map-root".into()),
                    kind: TwinNodeKind::TransformGroup,
                    visible: true,
                    selectable: false,
                    extra_props: region_grp_props,
                    ..Default::default()
                },
                // Local (-2, 0, 0) -> under root Ry(180)*S(1,8,-1) maps to world (+2, 0, 0)
                make_sub_group("grp-urumqi", "乌鲁木齐市", -2.0, 0.0),
                make_surface_mesh("mesh-urumqi", "grp-urumqi", "乌鲁木齐市"),
                // Local (+2, 0, 0) -> under root Ry(180)*S(1,8,-1) maps to world (-2, 0, 0)
                make_sub_group("grp-kashgar", "喀什地区", 2.0, 0.0),
                make_surface_mesh("mesh-kashgar", "grp-kashgar", "喀什地区"),
            ],
            ..Default::default()
        };

        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = mode;
        doc.active_board.layers.clear();
        doc.active_board.camera = CameraPose {
            position: [0.0, 10.0, 8.0],
            target: [0.0, 0.0, 0.0],
        };
        doc.active_board.twin_scene_doc = Some(twin_doc);
        doc
    }

    #[test]
    fn map3d_editor_click_selects_region_group_then_drills_into_leaf_mesh_and_centers_gizmo() {
        let mut s = TwinSurfaceState::new(
            build_two_region_map3d_doc(RenderMode::Editor),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        // Simulate propagated container world bounds (including selectable builtin folder `模型层`
        // and `map-root`) to ensure they NEVER hijack per-region clicking on the 3D canvas.
        s.sync_node_world_bounds(super::HashMap::from([
            (
                "group-models".to_owned(),
                NodeWorldBounds {
                    center: [0.0, 0.3, 0.0],
                    size: [8.0, 1.2, 4.0],
                },
            ),
            (
                "map-root".to_owned(),
                NodeWorldBounds {
                    center: [0.0, 0.3, 0.0],
                    size: [8.0, 1.2, 4.0],
                },
            ),
            (
                "grp-urumqi".to_owned(),
                NodeWorldBounds {
                    center: [2.0, 0.3, 0.0],
                    size: [2.0, 0.6, 2.0],
                },
            ),
            (
                "grp-kashgar".to_owned(),
                NodeWorldBounds {
                    center: [-2.0, 0.3, 0.0],
                    size: [2.0, 0.6, 2.0],
                },
            ),
        ]));
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);

        // Project world center of Urumqi (+2, 0.544, 0)
        let urumqi_px = crate::gizmo::project_world_point(
            Vec3::new(2.0, 0.544, 0.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("project urumqi");

        // 1st click selects region `模型组` (`grp-urumqi`), NOT `map-root` or `grp-kashgar`.
        s.pointer_down(urumqi_px[0], urumqi_px[1], 0, false, false, false);
        s.pointer_up(urumqi_px[0], urumqi_px[1], true);
        assert_eq!(s.doc.selected_ids, vec!["grp-urumqi".to_owned()]);

        // Active gizmo sits directly on Urumqi's world center (+2, ~0.544, 0), NOT [0, 0, 0]!
        let (gizmo_id, frame) = s
            .active_gizmo_frame()
            .expect("gizmo frame for map3d region");
        assert_eq!(gizmo_id, "grp-urumqi");
        assert!(
            (frame.origin.x - 2.0).abs() < 0.05 && frame.origin.z.abs() < 0.05,
            "expected gizmo centered at Urumqi (+2, y, 0), got {:?}",
            frame.origin
        );

        // 2nd click on the same region (slightly offset from gizmo handle) drills down to leaf `网格模型`.
        let urumqi_corner_px = crate::gizmo::project_world_point(
            Vec3::new(2.6, 0.544, 0.6),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("project urumqi corner");
        s.pointer_down(
            urumqi_corner_px[0],
            urumqi_corner_px[1],
            0,
            false,
            false,
            false,
        );
        s.pointer_up(urumqi_corner_px[0], urumqi_corner_px[1], true);
        assert_eq!(s.doc.selected_ids, vec!["mesh-urumqi".to_owned()]);
    }

    #[test]
    fn map3d_gizmo_translate_respects_ancestor_scale_and_reset_restores_centroid() {
        let mut s = TwinSurfaceState::new(
            build_two_region_map3d_doc(RenderMode::Editor),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.sync_viewport_size(1280.0, 720.0);
        s.doc.selected_ids = vec!["grp-urumqi".into()];

        // Lift Urumqi in world space by +0.8m -> under parent `scale.y = 8.0`, local Y must be +0.1 (not +0.8)!
        let (local_pos, _) = s
            .sync_paired_twin_node_position("grp-urumqi", [2.5, 0.8, -0.5])
            .expect("sync position");
        assert!(
            (local_pos[0] - (-2.5)).abs() < 1e-3,
            "local x={}",
            local_pos[0]
        );
        assert!(
            (local_pos[1] - 0.1).abs() < 1e-3,
            "local y={}",
            local_pos[1]
        );
        assert!(
            (local_pos[2] - (-0.5)).abs() < 1e-3,
            "local z={}",
            local_pos[2]
        );

        // Reset transform restores `mapRegionCentroid` ([-2, 0, 0]) and [0,0,0] rotation / [1,1,1] scale.
        s.reset_selected_transform();
        let urumqi = s.find_paired_twin_node("grp-urumqi").expect("urumqi node");
        assert_eq!(urumqi.position, [-2.0, 0.0, 0.0]);
        assert_eq!(urumqi.rotation_deg, [0.0, 0.0, 0.0]);
        assert_eq!(urumqi.scale, [1.0, 1.0, 1.0]);
    }

    #[test]
    fn map3d_runtime_ancestor_selectable_unhighlight_and_non_exclusive_multi_select() {
        let mut doc = build_two_region_map3d_doc(RenderMode::Preview);
        if let Some(twin) = doc.active_board.twin_scene_doc.as_mut() {
            for n in &mut twin.nodes {
                if n.id == "map-root" || n.id == "grp-province" {
                    n.extra_props.insert(
                        "child-selection-exclusive".into(),
                        TwinPropValue::Bool(false),
                    );
                }
                if n.id == "grp-urumqi" {
                    n.selectable = true;
                    n.highlight_on_pick = true;
                    n.extra_props.insert(
                        "allow-unhighlight-on-pick".into(),
                        TwinPropValue::Bool(true),
                    );
                }
                if n.id == "grp-kashgar" {
                    n.selectable = true;
                    n.highlight_on_pick = true;
                    n.extra_props.insert(
                        "allow-unhighlight-on-pick".into(),
                        TwinPropValue::Bool(false),
                    );
                }
            }
        }
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let urumqi_px = crate::gizmo::project_world_point(
            Vec3::new(2.0, 0.544, 0.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .unwrap();
        let kashgar_px = crate::gizmo::project_world_point(
            Vec3::new(-2.0, 0.544, 0.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .unwrap();

        // Click Urumqi (leaf mesh has selectable=false, ancestor grp-urumqi has selectable=true).
        s.pointer_down(urumqi_px[0], urumqi_px[1], 0, false, false, false);
        s.pointer_up(urumqi_px[0], urumqi_px[1], true);
        assert_eq!(s.scene_selection_ids(), vec!["grp-urumqi".to_owned()]);

        // Click Kashgar with child-selection-exclusive=false -> both stay highlighted!
        s.pointer_down(kashgar_px[0], kashgar_px[1], 0, false, false, false);
        s.pointer_up(kashgar_px[0], kashgar_px[1], true);
        assert_eq!(
            s.scene_selection_ids(),
            vec!["grp-urumqi".to_owned(), "grp-kashgar".to_owned()]
        );

        // Re-click Urumqi (allow-unhighlight-on-pick=true) -> deselects Urumqi only.
        s.pointer_down(urumqi_px[0], urumqi_px[1], 0, false, false, false);
        s.pointer_up(urumqi_px[0], urumqi_px[1], true);
        assert_eq!(s.scene_selection_ids(), vec!["grp-kashgar".to_owned()]);

        // Re-click Kashgar (allow-unhighlight-on-pick=false) -> stays selected!
        s.pointer_down(kashgar_px[0], kashgar_px[1], 0, false, false, false);
        s.pointer_up(kashgar_px[0], kashgar_px[1], true);
        assert_eq!(s.scene_selection_ids(), vec!["grp-kashgar".to_owned()]);
    }

    #[test]
    fn map3d_switch_node_state_applies_and_restores_transform_color_and_popup_visibility() {
        let mut doc = build_two_region_map3d_doc(RenderMode::Preview);
        if let Some(twin) = doc.active_board.twin_scene_doc.as_mut()
            && let Some(urumqi) = twin.nodes.iter_mut().find(|n| n.id == "grp-urumqi")
        {
            urumqi.extra_props.insert(
                "state:lifted:position".into(),
                TwinPropValue::Vec3([-2.0, 0.35, 0.0]),
            );
            urumqi.extra_props.insert(
                "state:lifted:rotationDeg".into(),
                TwinPropValue::Vec3([0.0, 15.0, 0.0]),
            );
            urumqi.extra_props.insert(
                "state:lifted:scale".into(),
                TwinPropValue::Vec3([1.1, 1.5, 1.1]),
            );
            urumqi.extra_props.insert(
                "state:lifted:color".into(),
                TwinPropValue::Str("#22d3ee".into()),
            );
            urumqi.extra_props.insert(
                "state:lifted:highlightColor".into(),
                TwinPropValue::Str("#00ffff".into()),
            );
        }
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        s.switch_node_state("", "grp-urumqi", "lifted")
            .expect("switch to lifted state");
        let lifted = s.find_paired_twin_node("grp-urumqi").unwrap();
        assert_eq!(lifted.position, [-2.0, 0.35, 0.0]);
        assert_eq!(lifted.rotation_deg, [0.0, 15.0, 0.0]);
        assert_eq!(lifted.scale, [1.1, 1.5, 1.1]);
        assert_eq!(lifted.highlight_color.as_deref(), Some("#00ffff"));
        assert_eq!(
            lifted.extra_props.get("color"),
            Some(&TwinPropValue::Str("#22d3ee".into()))
        );

        s.switch_node_state("", "grp-urumqi", "default")
            .expect("restore default state");
        let restored = s.find_paired_twin_node("grp-urumqi").unwrap();
        assert_eq!(restored.position, [-2.0, 0.0, 0.0]);
        assert_eq!(restored.rotation_deg, [0.0, 0.0, 0.0]);
        assert_eq!(restored.scale, [1.0, 1.0, 1.0]);
        assert_eq!(restored.extra_props.get("color"), None);

        // Verify non-marker region popup visibility tracks `selected_node_ids` & `hovered_node_id`.
        let hover_popup = digitaltwin_scene::TwinNodePopup {
            enabled: true,
            show_mode: digitaltwin_scene::TwinPopupShowMode::Hover,
            sync_hover_click: true,
            ..Default::default()
        };
        let mut snap = crate::plotting::triggers::OverlayInteractionSnapshot::default();
        assert!(!crate::plotting::triggers::is_popup_visible_for_item(
            &hover_popup,
            "grp-urumqi",
            None,
            &snap
        ));
        snap.hovered_node_id = Some("grp-urumqi".into());
        assert!(crate::plotting::triggers::is_popup_visible_for_item(
            &hover_popup,
            "grp-urumqi",
            None,
            &snap
        ));
        snap.hovered_node_id = None;
        snap.selected_node_ids = vec!["grp-urumqi".into()];
        assert!(crate::plotting::triggers::is_popup_visible_for_item(
            &hover_popup,
            "grp-urumqi",
            None,
            &snap
        ));
    }

    #[test]
    fn embedded_map3d_runtime_selection_enforces_unhighlight_and_non_exclusive_multi_select() {
        let mut inner = build_two_region_map3d_doc(RenderMode::Preview);
        if let Some(twin) = inner.active_board.twin_scene_doc.as_mut() {
            for n in &mut twin.nodes {
                if n.id == "map-root" || n.id == "grp-province" {
                    n.extra_props.insert(
                        "child-selection-exclusive".into(),
                        TwinPropValue::Bool(false),
                    );
                }
                if n.id == "grp-urumqi" {
                    n.selectable = true;
                    n.highlight_on_pick = true;
                    n.extra_props.insert(
                        "allow-unhighlight-on-pick".into(),
                        TwinPropValue::Bool(true),
                    );
                }
                if n.id == "grp-kashgar" {
                    n.selectable = true;
                    n.highlight_on_pick = true;
                    n.extra_props.insert(
                        "allow-unhighlight-on-pick".into(),
                        TwinPropValue::Bool(false),
                    );
                }
            }
        }
        let mut board_doc = sample_doc(SceneView::Board);
        board_doc.mode = RenderMode::Preview;
        board_doc.active_board.layers = vec![LayerNode {
            id: "whale-map-1".into(),
            name: "鲸孪生".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-whaletwin-blank".into()),
            center: [0.0, 0.0, 0.0],
            size: [960.0, 540.0, 1.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: Some(Box::new(inner.active_board)),
            node_ext: None,
        }];
        let mut s =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        assert!(s.apply_embedded_v2_node_selection("whale-map-1", "grp-urumqi"));
        assert_eq!(
            s.embedded_selection_for("whale-map-1"),
            vec!["grp-urumqi".to_owned()]
        );

        assert!(s.apply_embedded_v2_node_selection("whale-map-1", "grp-kashgar"));
        assert_eq!(
            s.embedded_selection_for("whale-map-1"),
            vec!["grp-urumqi".to_owned(), "grp-kashgar".to_owned()]
        );

        // Re-click Urumqi (`allow-unhighlight-on-pick = true`) -> removes Urumqi only.
        assert!(!s.apply_embedded_v2_node_selection("whale-map-1", "grp-urumqi"));
        assert_eq!(
            s.embedded_selection_for("whale-map-1"),
            vec!["grp-kashgar".to_owned()]
        );

        // Re-click Kashgar (`allow-unhighlight-on-pick = false`) -> stays selected!
        assert!(s.apply_embedded_v2_node_selection("whale-map-1", "grp-kashgar"));
        assert_eq!(
            s.embedded_selection_for("whale-map-1"),
            vec!["grp-kashgar".to_owned()]
        );
    }

    #[test]
    fn switch_node_state_toggle_prefix_and_container_cascade_uses_zero_rebuild_transform_targets() {
        let mut inner = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();

        let mut door_main = TwinSceneNode {
            id: "door-main-0".into(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: true,
            ..TwinSceneNode::default()
        };
        let mut leaf_l = TwinSceneNode {
            id: "door-main-0-l".into(),
            parent_id: Some("door-main-0".into()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        leaf_l
            .extra_props
            .insert("stateTransitionSec".into(), TwinPropValue::Float(0.7));
        leaf_l.extra_props.insert(
            "state:open:rotationDeg".into(),
            TwinPropValue::Vec3([0.0, -95.0, 0.0]),
        );

        let mut leaf_r = TwinSceneNode {
            id: "door-main-0-r".into(),
            parent_id: Some("door-main-0".into()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        leaf_r
            .extra_props
            .insert("stateTransitionSec".into(), TwinPropValue::Float(0.7));
        leaf_r.extra_props.insert(
            "state:open:rotationDeg".into(),
            TwinPropValue::Vec3([0.0, 95.0, 0.0]),
        );

        let mut shutter = TwinSceneNode {
            id: "door-shutter-east".into(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: true,
            scale: [1.0, 1.0, 1.0],
            ..TwinSceneNode::default()
        };
        shutter
            .extra_props
            .insert("stateTransitionSec".into(), TwinPropValue::Float(0.75));
        shutter.extra_props.insert(
            "state:open:scale".into(),
            TwinPropValue::Vec3([1.0, 0.1, 1.0]),
        );

        door_main.children = vec!["door-main-0-l".into(), "door-main-0-r".into()];
        twin.nodes = vec![door_main, leaf_l, leaf_r, shutter];
        inner.active_board.twin_scene_doc = Some(twin);

        let build_board_doc = || {
            let mut board_doc = sample_doc(SceneView::Board);
            board_doc.mode = RenderMode::Published;
            board_doc.active_board.layers = vec![LayerNode {
                id: "whaletwin-main".into(),
                name: "厂房3D".into(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::ThreeD,
                preset_id: Some("3d-whaletwin".into()),
                center: [0.0, 0.0, 0.0],
                size: [16.0, 1.0, 9.0],
                color: [1.0, 1.0, 1.0],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: Some(Box::new(inner.active_board.clone())),
                node_ext: None,
            }];
            board_doc
        };

        let mut s = TwinSurfaceState::new(
            build_board_doc(),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let rev0 = s.scene_revision;

        // 1. Toggle container `door-main-0` cascades to `door-main-0-l` & `door-main-0-r` without scene rebuild.
        s.switch_node_state("whaletwin-main", "door-main-0", "toggle:open")
            .expect("cascade toggle open");
        assert_eq!(
            s.scene_revision, rev0,
            "zero scene rebuild on transform tween"
        );
        assert!(s.live_transform_targets().contains_key("door-main-0-l"));
        assert!(s.live_transform_targets().contains_key("door-main-0-r"));
        assert!(!s.live_transform_targets().contains_key("door-shutter-east"));

        // 2. Prefix wildcard `door-*`: majority (2 of 3) are already open -> closes all back to default!
        s.switch_node_state("whaletwin-main", "door-*", "toggle:open")
            .expect("wildcard toggle majority close");
        assert_eq!(s.scene_revision, rev0);
        assert!(
            s.live_transform_targets()["door-main-0-l"]
                .rotation
                .angle_between(Quat::IDENTITY)
                < 1e-4
        );

        // 3. Prefix wildcard `door-*`: 0 of 3 open -> opens ALL 3 targets cleanly!
        s.switch_node_state("whaletwin-main", "door-*", "toggle:open")
            .expect("wildcard toggle open all");
        assert_eq!(s.scene_revision, rev0);
        assert!(
            (s.live_transform_targets()["door-shutter-east"].scale.y - 0.1).abs() < 1e-4,
            "shutter scale target must be [1, 0.1, 1]"
        );

        // 4. Same-board 2D HUD `update_document` preserves all open door states!
        s.update_document(
            build_board_doc(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        let emb = s
            .find_embedded_board("whaletwin-main")
            .expect("embedded board");
        let emb_nodes = &emb.twin_scene_doc.as_ref().expect("twin").nodes;
        assert!(
            (emb_nodes[3].scale[1] - 0.1).abs() < 1e-4,
            "same-board update_document must preserve open shutter state"
        );
    }

    #[test]
    fn editor_board_selected_whaletwin_zooms_through_2d_overlay_and_when_locked_or_on_backboard() {
        // 1. Selected `whaletwin-layer` covered by `top-2d-card` zooms on wheel at overlay point.
        let mut doc = embedded_board_doc(false, true);
        doc.mode = RenderMode::Editor;
        doc.active_board
            .layers
            .retain(|l| l.id == "whaletwin-layer");
        let (bc, bs) = board_rect_to_world(
            Rect2D::new(700.0, 350.0, 400.0, 200.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        doc.active_board.layers.push(LayerNode {
            id: "top-2d-card".into(),
            name: "顶部卡片".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: bc,
            size: bs,
            color: [0.2, 0.6, 0.9],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        });
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let transform = s.recompute_transform(false);
        let top_vp = transform.board_rect_to_viewport(Rect2D::new(700.0, 350.0, 400.0, 200.0));

        // When `top-2d-card` is selected, wheel over `top-2d-card` does NOT zoom `whaletwin-layer`.
        s.doc.selected_ids = vec!["top-2d-card".into()];
        let cam_before = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;
        s.wheel(
            top_vp.center_x(),
            top_vp.center_y(),
            0.0,
            -120.0,
            false,
            false,
        );
        assert_eq!(
            s.find_embedded_board("whaletwin-layer")
                .expect("embedded")
                .camera,
            cam_before
        );

        // When `whaletwin-layer` is selected, wheel over `top-2d-card` dollies `whaletwin-layer`.
        s.doc.selected_ids = vec!["whaletwin-layer".into()];
        s.wheel(
            top_vp.center_x(),
            top_vp.center_y(),
            0.0,
            -120.0,
            false,
            false,
        );
        let cam_after_overlay = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;
        assert_ne!(cam_after_overlay.position, cam_before.position);

        // Locked selected `whaletwin-layer` also dollies via wheel.
        s.doc.active_board.layers[0].locked = true;
        s.wheel(
            top_vp.center_x(),
            top_vp.center_y(),
            0.0,
            -120.0,
            false,
            false,
        );
        let cam_after_locked = s
            .find_embedded_board("whaletwin-layer")
            .expect("embedded")
            .camera;
        assert_ne!(cam_after_locked.position, cam_after_overlay.position);

        // Debounced commit flushes after 0.18s once inertia settles.
        s.outgoing_events.clear();
        for _ in 0..80 {
            s.step_camera_frame(0.05, [1280.0, 720.0]);
        }
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { commit: true, .. }))
        );

        // 2. `whaletwin-layer` residing on `backboard` also dollies via wheel.
        let mut back_doc = embedded_board_doc(false, true);
        back_doc.mode = RenderMode::Editor;
        let back_whale = back_doc
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "whaletwin-layer")
            .expect("whaletwin")
            .clone();
        back_doc.active_board.layers.clear();
        back_doc.backboard = Some(BoardLayerStack {
            id: "backboard".into(),
            name: "底板".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![back_whale],
            twin_scene_doc: None,
        });
        let mut s_back =
            TwinSurfaceState::new(back_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s_back.sync_viewport_size(1280.0, 720.0);
        let back_cam0 = s_back
            .find_embedded_board("whaletwin-layer")
            .expect("back embedded")
            .camera;
        s_back.wheel(640.0, 360.0, 0.0, -120.0, false, false);
        let back_cam1 = s_back
            .find_embedded_board("whaletwin-layer")
            .expect("back embedded")
            .camera;
        assert_ne!(back_cam1.position, back_cam0.position);
    }

    #[test]
    fn scene3d_wheel_zoom_debounces_commit_until_settled_and_updates_ortho_width() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        let mut cam = digitaltwin_scene::TwinCameraDef {
            ortho: true,
            ortho_width: Some(24.0),
            ..digitaltwin_scene::TwinCameraDef::default()
        };
        cam.inertia.zoom_inertia = 0.0;
        doc.active_board.camera = cam.pose;
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            cameras: vec![cam],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let initial_ow = s.active_projection_params([1280.0, 720.0]).ortho_width;
        assert!((initial_ow - 24.0).abs() < 1e-4);

        s.outgoing_events.clear();
        s.wheel(640.0, 360.0, 0.0, -120.0, false, false);
        s.wheel(640.0, 360.0, 0.0, -120.0, false, false);
        let zoomed_in_ow = s.active_projection_params([1280.0, 720.0]).ortho_width;
        assert!(
            zoomed_in_ow < initial_ow,
            "negative wheel dy must shrink active ortho_width: {zoomed_in_ow}"
        );
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { commit: true, .. })),
            "wheel must not synchronously emit commit: true"
        );
        assert!(
            s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { commit: false, .. })),
            "wheel must emit uncommitted pose immediately"
        );

        // Zoom out via positive wheel dy.
        s.wheel(640.0, 360.0, 0.0, 480.0, false, false);
        let zoomed_out_ow = s.active_projection_params([1280.0, 720.0]).ortho_width;
        assert!(zoomed_out_ow > zoomed_in_ow);

        // Settle debounce window (0.18s) and verify exactly one committed pose event.
        s.outgoing_events.clear();
        s.step_camera_frame(0.10, [1280.0, 720.0]);
        assert!(
            !s.outgoing_events
                .iter()
                .any(|e| matches!(e, CanvasEvent::CameraChanged { commit: true, .. }))
        );
        s.step_camera_frame(0.10, [1280.0, 720.0]);
        let committed: Vec<_> = s
            .outgoing_events
            .iter()
            .filter(|e| matches!(e, CanvasEvent::CameraChanged { commit: true, .. }))
            .collect();
        assert_eq!(committed.len(), 1);
    }

    #[test]
    fn wheel_zoom_focuses_and_zooms_around_selected_3d_model_center() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera = CameraPose {
            position: [12.0, 9.0, 14.0],
            target: [0.0, 0.7, 0.0],
        };
        let mut tank = doc.active_board.layers[0].clone();
        tank.id = "tank-left".into();
        tank.name = "储罐A".into();
        tank.center = [-9.0, 2.0, 5.0];
        tank.size = [4.0, 4.0, 4.0];
        doc.active_board.layers = vec![tank];
        doc.selected_ids = vec!["tank-left".into()];

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        let model_center = Vec3::new(-9.0, 2.0, 5.0);
        let init_pos_dist =
            Vec3::from_array(s.doc.active_board.camera.position).distance(model_center);
        let init_tgt_dist =
            Vec3::from_array(s.doc.active_board.camera.target).distance(model_center);

        for _ in 0..8 {
            s.wheel(640.0, 360.0, 0.0, -120.0, false, false);
        }
        let zoomed_pos_dist =
            Vec3::from_array(s.doc.active_board.camera.position).distance(model_center);
        let zoomed_tgt_dist =
            Vec3::from_array(s.doc.active_board.camera.target).distance(model_center);
        assert!(
            zoomed_pos_dist < init_pos_dist * 0.4,
            "zoom in should move camera directly toward selected model ({zoomed_pos_dist} vs {init_pos_dist})"
        );
        assert!(
            zoomed_tgt_dist < init_tgt_dist * 0.05,
            "zoom in should pull camera target onto selected model center ({zoomed_tgt_dist})"
        );

        // Zoom out should stay centered on the selected model and increase distance from it.
        s.wheel(640.0, 360.0, 0.0, 120.0, false, false);
        let zoomed_out_pos_dist =
            Vec3::from_array(s.doc.active_board.camera.position).distance(model_center);
        assert!(zoomed_out_pos_dist > zoomed_pos_dist * 1.1);
        assert!(
            Vec3::from_array(s.doc.active_board.camera.target).distance(model_center)
                <= zoomed_tgt_dist + 1e-4
        );
    }

    #[test]
    fn frame_selected_and_wheel_resolve_v2_node_anchor_without_synced_mesh_bounds() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera = CameraPose {
            position: [12.0, 9.0, 14.0],
            target: [0.0, 0.7, 0.0],
        };
        doc.active_board.layers.clear();
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![TwinSceneNode {
                id: "v2-robot".into(),
                name: "机械臂".into(),
                kind: TwinNodeKind::GltfModel,
                visible: true,
                selectable: true,
                position: [14.0, 1.0, -6.0],
                scale: [2.0, 2.0, 2.0],
                ..TwinSceneNode::default()
            }],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });
        doc.selected_ids = vec!["v2-robot".into()];

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);

        s.frame_selected();
        let framed_target = Vec3::from_array(s.doc.active_board.camera.target);
        let expected = Vec3::new(14.0, 1.0, -6.0);
        assert!(
            framed_target.distance(expected) < 0.05,
            "frame_selected must fall back to v2 node world anchor: {framed_target:?}"
        );
    }

    #[test]
    fn editor_click_selects_library_model_piece_even_when_runtime_selectable_is_false_and_skips_manager_and_ground()
     {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        doc.active_board.camera = CameraPose {
            position: [0.0, 12.0, 18.0],
            target: [0.0, 1.0, 0.0],
        };
        doc.active_board.layers = vec![
            LayerNode {
                id: "layer-ground-default".into(),
                name: "平面".into(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::Shape,
                preset_id: Some("3d-ground".into()),
                center: [0.0, 0.0, 0.0],
                size: [1000.0, 0.02, 1000.0],
                color: [0.7, 0.7, 0.7],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            },
            LayerNode {
                id: "layer-lamp-1".into(),
                name: "路灯 1".into(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::ThreeD,
                preset_id: Some("3d-model-traffic-lamp".into()),
                center: [0.0, 0.0, 0.0],
                size: [2.0, 4.0, 2.0],
                color: [0.8, 0.8, 0.8],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            },
        ];
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "node-ground-default".into(),
                    name: "平面".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    selectable: false,
                    extra_props: std::collections::BTreeMap::from([(
                        "sourceLayerId".to_owned(),
                        TwinPropValue::Str("layer-ground-default".to_owned()),
                    )]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "node-lamp-manager".into(),
                    name: "路灯".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: true,
                    selectable: true,
                    children: vec!["node-lamp-piece".into()],
                    extra_props: std::collections::BTreeMap::from([(
                        "kitPieceType".to_owned(),
                        TwinPropValue::Str("model-manager-v2".to_owned()),
                    )]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "node-lamp-piece".into(),
                    name: "路灯 1".into(),
                    parent_id: Some("node-lamp-manager".into()),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    selectable: false,
                    highlight_on_pick: true,
                    highlight_color: Some("#ffff00".into()),
                    position: [0.0, 0.0, 0.0],
                    extra_props: std::collections::BTreeMap::from([
                        (
                            "kitPieceType".to_owned(),
                            TwinPropValue::Str("model-piece-v2".to_owned()),
                        ),
                        (
                            "sourceLayerId".to_owned(),
                            TwinPropValue::Str("layer-lamp-1".to_owned()),
                        ),
                    ]),
                    ..TwinSceneNode::default()
                },
            ],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.node_world_bounds.insert(
            "node-lamp-piece".into(),
            NodeWorldBounds {
                center: [0.0, 2.5, 0.0],
                size: [2.0, 5.0, 2.0],
            },
        );
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let top_px = crate::gizmo::project_world_point(
            Vec3::new(0.0, 4.2, 0.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("project upper mesh");
        let ground_px = crate::gizmo::project_world_point(
            Vec3::new(8.0, 0.0, 2.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("project ground");

        // Hovering a regular library model in Editor mode must NOT set yellow hover highlight.
        s.pointer_move(top_px[0], top_px[1], false, false);
        assert_eq!(s.overlay.hovered_id, None);

        // Clicking upper mesh selects the paired piece layer (not manager) and activates gizmo.
        s.pointer_down(top_px[0], top_px[1], 0, false, false, false);
        s.pointer_up(top_px[0], top_px[1], true);
        assert_eq!(s.doc.selected_ids, vec!["layer-lamp-1".to_owned()]);
        assert!(s.active_gizmo_frame().is_some());

        // Selecting a model-manager-v2 directly must NOT render a stray transform gizmo.
        s.doc.selected_ids = vec!["node-lamp-manager".to_owned()];
        assert!(s.active_gizmo_frame().is_none());

        // Clicking empty default ground clears selection and never selects ground.
        s.pointer_down(ground_px[0], ground_px[1], 0, false, false, false);
        s.pointer_up(ground_px[0], ground_px[1], true);
        assert!(s.doc.selected_ids.is_empty());

        // In runtime Preview mode, `selectable: false` must remain unpickable.
        s.doc.mode = RenderMode::Preview;
        s.pointer_down(top_px[0], top_px[1], 0, false, false, false);
        s.pointer_up(top_px[0], top_px[1], true);
        assert!(s.scene_selection_ids().is_empty());
    }

    #[test]
    fn update_document_preserves_active_3d_gizmo_drag_pose_until_pointer_up() {
        let build_doc = || {
            let mut doc = sample_doc(SceneView::Scene);
            doc.active_board.layers = vec![LayerNode {
                id: "layer-lamp-drag".into(),
                name: "常规路灯 1".into(),
                group_id: None,
                parent_id: None,
                category: WidgetCategory::ThreeD,
                preset_id: Some("3d-model-traffic-lamp".into()),
                center: [0.0, 0.0, 0.0],
                size: [1.5, 8.0, 0.5],
                color: [0.8, 0.8, 0.8],
                hidden: false,
                locked: false,
                style: WidgetStyle::default(),
                widget_config: WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            }];
            doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
                nodes: vec![TwinSceneNode {
                    id: "node-lamp-drag".into(),
                    name: "常规路灯 1".into(),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    selectable: false,
                    position: [0.0, 0.0, 0.0],
                    extra_props: std::collections::BTreeMap::from([
                        (
                            "kitPieceType".to_owned(),
                            TwinPropValue::Str("model-piece-v2".to_owned()),
                        ),
                        (
                            "sourceLayerId".to_owned(),
                            TwinPropValue::Str("layer-lamp-drag".to_owned()),
                        ),
                    ]),
                    ..TwinSceneNode::default()
                }],
                ..digitaltwin_scene::TwinSceneDocument::default()
            });
            doc.selected_ids = vec!["layer-lamp-drag".into()];
            doc
        };

        let mut s =
            TwinSurfaceState::new(build_doc(), FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.set_gizmo_mode(GizmoMode::Translate);

        let (_, frame) = s.active_gizmo_frame().expect("active gizmo frame");
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let y_tip =
            crate::gizmo::project_world_point(frame.positive_tip(1), cam, &proj, s.viewport_size)
                .expect("project Y arrow tip");

        s.pointer_down(y_tip[0], y_tip[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::AxisY));
        s.pointer_move(y_tip[0], y_tip[1] - 120.0, false, false);
        let dragged_y = s.doc.active_board.layers[0].center[1];
        assert!(
            dragged_y > 1.0,
            "expected elevated Y after gizmo drag, got {dragged_y}"
        );

        // Simulate React re-rendering on LayerTransformPreview and pushing the pre-drag doc at Y=0.
        s.update_document(
            build_doc(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        assert!(
            (s.doc.active_board.layers[0].center[1] - dragged_y).abs() < 1e-4,
            "update_document must preserve dragged layer Y during active Gizmo3D gesture"
        );
        let paired_node_y =
            s.doc.active_board.twin_scene_doc.as_ref().unwrap().nodes[0].position[1];
        assert!(
            (paired_node_y - dragged_y).abs() < 1e-4,
            "update_document must preserve paired v2 node Y during active Gizmo3D gesture"
        );
        let (_, mid_frame) = s.active_gizmo_frame().expect("mid-drag gizmo frame");
        assert!(
            (mid_frame.origin.y - dragged_y).abs() < 1e-4,
            "active_gizmo_frame origin Y must stay elevated so ground-drop guide line renders"
        );

        s.outgoing_events.clear();
        s.pointer_up(y_tip[0], y_tip[1] - 120.0, true);
        let committed_y = s.outgoing_events.iter().find_map(|e| match e {
            CanvasEvent::LayerTransformCommitted { id, center, .. } if id == "layer-lamp-drag" => {
                Some(center[1])
            }
            _ => None,
        });
        assert!(
            committed_y.is_some_and(|y| (y - dragged_y).abs() < 1e-3 && y > 1.0),
            "pointer_up must commit the elevated Y pose instead of snapping back to 0: {committed_y:?}"
        );
    }

    #[test]
    fn resolve_node_subtree_world_bounds_includes_library_gltf_mesh_bounds_alongside_child_spotlight()
     {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.layers = vec![LayerNode {
            id: "layer-lamp-focus".into(),
            name: "常规路灯 1".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-model-traffic-lamp".into()),
            center: [0.0, 0.0, 0.0],
            size: [1.5, 8.0, 0.5],
            color: [0.8, 0.8, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }];
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "node-lamp-focus".into(),
                    name: "常规路灯 1".into(),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    selectable: false,
                    position: [0.0, 0.0, 0.0],
                    children: vec!["node-lamp-spotlight".into()],
                    extra_props: std::collections::BTreeMap::from([
                        (
                            "kitPieceType".to_owned(),
                            TwinPropValue::Str("model-piece-v2".to_owned()),
                        ),
                        (
                            "sourceLayerId".to_owned(),
                            TwinPropValue::Str("layer-lamp-focus".to_owned()),
                        ),
                    ]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "node-lamp-spotlight".into(),
                    name: "路灯体积光".into(),
                    parent_id: Some("node-lamp-focus".into()),
                    kind: TwinNodeKind::SpotLight,
                    visible: true,
                    selectable: false,
                    position: [0.0, 0.0, 0.0],
                    ..TwinSceneNode::default()
                },
            ],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });
        doc.selected_ids = vec!["layer-lamp-focus".into()];

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.node_world_bounds.insert(
            "node-lamp-focus".into(),
            NodeWorldBounds {
                center: [0.0, 4.0, 0.0],
                size: [1.5, 8.0, 0.5],
            },
        );
        s.node_world_bounds.insert(
            "node-lamp-spotlight".into(),
            NodeWorldBounds {
                center: [0.0, 0.0, 0.0],
                size: [0.7, 0.7, 0.7],
            },
        );

        let focus_center = s
            .resolve_selected_focus_center()
            .expect("selected focus center");
        assert!(
            focus_center[1] > 3.5 && focus_center[1] < 4.5,
            "focus center Y must reflect 8m GLB mesh height (~4.0), not child spotlight (~0.0), got {focus_center:?}"
        );

        s.focus_marker_view("", "layer-lamp-focus", 0.0)
            .expect("focus_marker_view");
        let cam = s.doc.active_board.camera;
        assert!(
            cam.target[1] > 3.5 && cam.target[1] < 4.5,
            "focus_marker_view target Y must center on full 8m lamp (~4.0), got {:?}",
            cam.target
        );
        let dist = Vec3::from_array(cam.position).distance(Vec3::from_array(cam.target));
        assert!(
            dist >= 12.0,
            "focus_marker_view distance must frame full 8m lamp without top clipping, got {dist}"
        );
    }

    #[test]
    fn gizmo_translate_snap_aligns_to_ground_and_neighbor_bounds_with_guides() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera = CameraPose {
            position: [0.0, 6.0, 14.0],
            target: [0.0, 1.0, 0.0],
        };
        doc.active_board.twin_scene_doc = Some(digitaltwin_scene::TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "box-drag".into(),
                    name: "Dragged".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    selectable: true,
                    position: [0.0, 1.15, 0.0],
                    scale: [2.0, 2.0, 2.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "box-neighbor".into(),
                    name: "Neighbor".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    selectable: true,
                    position: [5.0, 1.0, 0.0],
                    scale: [2.0, 2.0, 2.0],
                    ..TwinSceneNode::default()
                },
            ],
            ..digitaltwin_scene::TwinSceneDocument::default()
        });
        doc.selected_ids = vec!["box-drag".into()];

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.node_world_bounds.insert(
            "box-drag".into(),
            NodeWorldBounds {
                center: [0.0, 1.15, 0.0],
                size: [2.0, 2.0, 2.0],
            },
        );
        s.node_world_bounds.insert(
            "box-neighbor".into(),
            NodeWorldBounds {
                center: [5.0, 1.0, 0.0],
                size: [2.0, 2.0, 2.0],
            },
        );

        let proj = s.active_projection_params(s.viewport_size);
        let (_, frame) = s.active_gizmo_frame().expect("gizmo frame");
        let y_tip = crate::gizmo::project_world_point(
            frame.positive_tip(1),
            s.doc.active_board.camera,
            &proj,
            s.viewport_size,
        )
        .expect("project Y arrow tip");

        // 1. Free drag (gizmo_snap = false) emits no snap guides and allows free offset.
        s.pointer_down(y_tip[0], y_tip[1], 0, false, false, false);
        s.pointer_move(y_tip[0], y_tip[1] + 6.0, false, false);
        assert!(s.active_gizmo_snap_guides.is_empty());
        assert!(
            s.overlay
                .hud_text
                .as_deref()
                .is_some_and(|t| t.contains("ΔY")),
            "HUD text must show signed ΔY during free drag: {:?}",
            s.overlay.hud_text
        );
        s.pointer_up(y_tip[0], y_tip[1] + 6.0, false);

        // 2. With gizmo_snap enabled: compute_3d_translate_snap snaps near Y=0 to exact ground contact
        //    and near neighbor box face (X=4.0 -> drag max X aligns flush with neighbor min X at 3.0) with guides.
        s.set_gizmo_snap(true);
        let start_bounds =
            s.resolve_gizmo_start_bounds("box-drag", [0.0, 1.15, 0.0], [2.0, 2.0, 2.0]);
        let (snapped_ground, ground_guides) = s.compute_3d_translate_snap(
            "box-drag",
            Vec3::new(0.0, 1.15, 0.0),
            start_bounds,
            Vec3::new(0.0, -0.05, 0.0),
            [false, true, false],
        );
        assert!(
            (snapped_ground.y - 1.0).abs() < 1e-4,
            "dragged box bottom must snap cleanly to Y=0 (center Y=1.0), got {}",
            snapped_ground.y
        );
        assert_eq!(ground_guides.len(), 1);
        assert!(ground_guides[0].is_ground);
        assert_eq!(ground_guides[0].label, "贴地");

        let (snapped_neighbor, nb_guides) = s.compute_3d_translate_snap(
            "box-drag",
            Vec3::new(0.0, 1.15, 0.0),
            start_bounds,
            Vec3::new(2.92, 0.0, 0.0),
            [true, false, false],
        );
        assert!(
            (snapped_neighbor.x - 3.0).abs() < 1e-4,
            "dragged box max-X must snap flush to neighbor min-X=4.0 (center X=3.0), got {}",
            snapped_neighbor.x
        );
        assert_eq!(nb_guides.len(), 1);
        assert!(!nb_guides[0].is_ground);
        assert_eq!(nb_guides[0].label, "贴合");

        // 3. Real pointer drag with Shift clears guides and HUD text on pointer_up.
        s.set_gizmo_snap(false);
        let x_tip = crate::gizmo::project_world_point(
            frame.positive_tip(0),
            s.doc.active_board.camera,
            &proj,
            s.viewport_size,
        )
        .expect("project X arrow tip");
        s.pointer_down(x_tip[0], x_tip[1], 0, true, false, false);
        s.pointer_move(x_tip[0] + 18.0, x_tip[1], true, false);
        assert!(
            s.overlay
                .hud_text
                .as_deref()
                .is_some_and(|t| t.contains("ΔX") && t.contains("网格吸附")),
            "HUD text should indicate ΔX + grid snap fallback: {:?}",
            s.overlay.hud_text
        );
        s.pointer_up(x_tip[0] + 18.0, x_tip[1], true);
        assert!(s.active_gizmo_snap_guides.is_empty());
        assert!(s.overlay.hud_text.is_none());
    }

    #[test]
    fn hidden_popup_container_children_do_not_intercept_2d_editor_clicks_or_runtime_3d_reopen() {
        let mut car_node = digitaltwin_scene::TwinSceneNode {
            id: "node-hatchback-1".into(),
            name: "俩厢车白1".into(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            selectable: true,
            position: [0.0, 0.0, 0.0],
            popup: Some(digitaltwin_scene::TwinNodePopup {
                enabled: true,
                panel_uid: Some("popup-vehicle-info".into()),
                mode: digitaltwin_scene::TwinPopupMode::ThreeDFollow,
                size: [20.0, 10.0],
                offset: [0.0, 10.0, 0.0],
                show_mode: digitaltwin_scene::TwinPopupShowMode::All,
                ..digitaltwin_scene::TwinNodePopup::default()
            }),
            ..digitaltwin_scene::TwinSceneNode::default()
        };
        car_node.extra_props.insert(
            "sourceLayerId".into(),
            TwinPropValue::Str("layer-hatchback-1".into()),
        );

        let embedded = BoardLayerStack {
            id: "whaletwin-scene".into(),
            name: "3D场景".into(),
            view: SceneView::Scene,
            camera: CameraPose {
                position: [0.0, 4.0, 14.0],
                target: [0.0, 0.7, 0.0],
            },
            settings: BoardSettings::default(),
            layers: vec![],
            twin_scene_doc: Some(digitaltwin_scene::TwinSceneDocument {
                nodes: vec![car_node],
                ..digitaltwin_scene::TwinSceneDocument::default()
            }),
        };

        let make_board_layer =
            |id: &str,
             name: &str,
             parent_id: Option<&str>,
             category: WidgetCategory,
             preset_id: &str,
             center: [f32; 3],
             size: [f32; 3],
             hidden: bool,
             twin_scene: Option<Box<BoardLayerStack>>| {
                LayerNode {
                    id: id.into(),
                    name: name.into(),
                    group_id: None,
                    parent_id: parent_id.map(str::to_owned),
                    category,
                    preset_id: Some(preset_id.into()),
                    center,
                    size,
                    color: [1.0, 1.0, 1.0],
                    hidden,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene,
                    node_ext: None,
                }
            };

        let mut twin_layer = make_board_layer(
            "whaletwin-main",
            "我的空白地面3D场景",
            None,
            WidgetCategory::ThreeD,
            "3d-whaletwin",
            [0.0, 0.0, 0.0],
            [1920.0, 1080.0, 1.0],
            false,
            Some(Box::new(embedded)),
        );
        twin_layer.widget_config.should_load = true;

        // Hidden popup container positioned dead center `[745..1095, 423..631]` with
        // a non-hidden child whose `parent_id` points to the hidden container.
        let popup_root = make_board_layer(
            "popup-vehicle-info",
            "车辆信息弹窗",
            None,
            WidgetCategory::Suite,
            "kit-popup",
            [920.0 - 960.0, 540.0 - 527.0, 0.0],
            [350.0, 208.0, 1.0],
            true,
            None,
        );
        let popup_child = make_board_layer(
            "popup-vehicle-title",
            "车辆信息标题",
            Some("popup-vehicle-info"),
            WidgetCategory::Text,
            "text-basic",
            [920.0 - 960.0, 540.0 - 527.0, 0.0],
            [350.0, 208.0, 1.0],
            false,
            None,
        );

        let base_board = BoardLayerStack {
            id: "board-main".into(),
            name: "子看板1".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![twin_layer, popup_root, popup_child],
            twin_scene_doc: None,
        };

        // 1. Editor 2D click dead center must select `whaletwin-main`, NOT hidden popup container/child.
        let mut editor_doc = sample_doc(SceneView::Board);
        editor_doc.mode = RenderMode::Editor;
        editor_doc.active_board = base_board.clone();
        let mut editor_state =
            TwinSurfaceState::new(editor_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        editor_state.sync_viewport_size(1920.0, 1080.0);
        let transform = compute_artboard_viewport(
            editor_state.viewport_size,
            [1920.0, 1080.0],
            RenderMode::Editor,
            editor_state.doc.active_board.settings.display_mode,
            editor_state.doc.zoom,
            editor_state.doc.pan_offset,
        );
        editor_state.last_transform = transform;
        let center_vp = transform.board_rect_to_viewport(Rect2D::new(920.0, 527.0, 1.0, 1.0));
        editor_state.pointer_down(center_vp.x, center_vp.y, 0, false, false, false);
        editor_state.pointer_up(center_vp.x, center_vp.y, true);
        assert_eq!(
            editor_state.doc.selected_ids,
            vec!["whaletwin-main".to_owned()],
            "clicking over non-hidden child of hidden popup container must hit underlying 3D layer"
        );

        // 2. Preview click on the car INSIDE the hidden popup's 2D box must pass through to
        //    the embedded 3D scene and reopen the dismissed popup.
        let mut preview_doc = sample_doc(SceneView::Board);
        preview_doc.mode = RenderMode::Preview;
        preview_doc.active_board = base_board;
        let mut preview_state =
            TwinSurfaceState::new(preview_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        preview_state.sync_viewport_size(1920.0, 1080.0);
        let p_transform = compute_artboard_viewport(
            preview_state.viewport_size,
            [1920.0, 1080.0],
            RenderMode::Preview,
            preview_state.doc.active_board.settings.display_mode,
            preview_state.doc.zoom,
            preview_state.doc.pan_offset,
        );
        preview_state.last_transform = p_transform;
        preview_state.node_world_bounds.insert(
            "node-hatchback-1".into(),
            NodeWorldBounds {
                center: [0.0, 0.72, 0.0],
                size: [1.84, 1.44, 4.36],
            },
        );
        preview_state.dismiss_popup("embedded:whaletwin-main", "node-hatchback-1", None);
        assert!(preview_state.is_popup_dismissed(
            "embedded:whaletwin-main",
            "node-hatchback-1",
            None
        ));

        // Car sits at world `(0, 0.7, 0)` which projects to viewport center `(960, 540)` —
        // directly inside the hidden popup's `[745..1095, 423..631]` rectangle!
        preview_state.pointer_down(960.0, 540.0, 0, false, false, false);
        preview_state.pointer_up(960.0, 540.0, true);
        assert!(
            !preview_state.is_popup_dismissed("embedded:whaletwin-main", "node-hatchback-1", None),
            "clicking car inside hidden popup's 2D rect in Preview mode must reopen dismissed popup"
        );
    }

    #[test]
    fn ao_region_scale_gizmo_scales_from_100_instead_of_crushing_to_unit_scale() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        doc.selected_ids = vec!["node-ao-1".to_owned()];

        let mut ao_props = BTreeMap::new();
        ao_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("ao-region".into()),
        );
        ao_props.insert("aoMaterialId".into(), TwinPropValue::Str("mat-ao-1".into()));
        ao_props.insert(
            "size".into(),
            TwinPropValue::FloatList(vec![100.0, 100.0, 100.0]),
        );

        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.materials.push(digitaltwin_scene::TwinMaterialDef {
            id: "mat-ao-1".into(),
            name: "AO区域材质".into(),
            kind: digitaltwin_scene::TwinMaterialKind::AoRegion,
            ao_region: Some(digitaltwin_scene::TwinAoRegionConfig {
                center: [0.0, 0.0, 0.0],
                size: [100.0, 100.0, 100.0],
                intensity: 1.0,
                radius: 2.0,
            }),
            ..digitaltwin_scene::TwinMaterialDef::default()
        });
        twin.nodes.push(TwinSceneNode {
            id: "node-ao-1".into(),
            name: "AO区域".into(),
            kind: TwinNodeKind::TransformGroup,
            material_id: Some("mat-ao-1".into()),
            visible: true,
            position: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            extra_props: ao_props,
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.set_gizmo_mode(GizmoMode::Scale);

        let (gid, frame) = s.active_gizmo_frame().expect("ao-region scale gizmo frame");
        assert_eq!(gid, "node-ao-1");
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let x_tip = crate::gizmo::project_world_point(
            frame.origin + frame.signed_axis(0) * (frame.length * 0.78),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("x scale handle");

        s.outgoing_events.clear();
        s.pointer_down(x_tip[0], x_tip[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::AxisX));
        s.pointer_move(x_tip[0] + 45.0, x_tip[1], false, false);
        s.pointer_up(x_tip[0] + 45.0, x_tip[1], true);

        let committed_size = s.outgoing_events.iter().find_map(|e| match e {
            CanvasEvent::LayerTransformCommitted { id, size, .. } if id == "node-ao-1" => {
                Some(*size)
            }
            _ => None,
        });
        let sz = committed_size.expect("committed AO region scale");
        assert!(
            sz[0] > 90.0 && (sz[0] - 100.0).abs() > 0.2,
            "AO region X scale must adjust around 100m instead of collapsing to ~1m: {sz:?}"
        );
        assert!((sz[1] - 100.0).abs() < 1e-3 && (sz[2] - 100.0).abs() < 1e-3);
        let mat_sz = s
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .expect("twin doc")
            .materials[0]
            .ao_region
            .as_ref()
            .expect("ao_region")
            .size;
        assert!((mat_sz[0] - sz[0]).abs() < 1e-3);
    }

    #[test]
    fn walk_and_fps_camera_gizmo_translate_and_rotate_update_pose_and_commit() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        doc.selected_ids = vec!["cam-walk-1".to_owned()];

        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.main_camera_id = Some("cam-main".into());
        twin.cameras.push(TwinCameraDef {
            id: "cam-main".into(),
            name: "鸟瞰相机".into(),
            kind: TwinCameraKind::ArcRotate,
            pose: doc.active_board.camera,
            ..TwinCameraDef::default()
        });
        twin.cameras.push(TwinCameraDef {
            id: "cam-walk-1".into(),
            name: "漫游相机".into(),
            kind: TwinCameraKind::Walk,
            pose: CameraPose {
                position: [0.0, 2.0, 0.0],
                target: [0.0, 2.0, -5.0],
            },
            rotation_deg: [0.0, 0.0, 0.0],
            ..TwinCameraDef::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        s.set_gizmo_mode(GizmoMode::Translate);

        // 1. Translate along Y axis moves both cam.pose.position and cam.pose.target
        let (gid, frame) = s.active_gizmo_frame().expect("walk camera translate gizmo");
        assert_eq!(gid, "cam-walk-1");
        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);
        let y_tip =
            crate::gizmo::project_world_point(frame.positive_tip(1), cam, &proj, s.viewport_size)
                .expect("y tip");

        s.outgoing_events.clear();
        s.pointer_down(y_tip[0], y_tip[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::AxisY));
        s.pointer_move(y_tip[0], y_tip[1] - 70.0, false, false);
        s.pointer_up(y_tip[0], y_tip[1] - 70.0, true);

        let walked = &s
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .expect("doc")
            .cameras[1];
        assert!(
            walked.pose.position[1] > 2.5,
            "walk camera Y should translate upward: {:?}",
            walked.pose.position
        );
        assert!(
            (walked.pose.target[1] - walked.pose.position[1]).abs() < 1e-3,
            "walk camera target Y must shift with position"
        );
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerTransformCommitted { id, center, .. }
                if id == "cam-walk-1" && center[1] > 2.5
        )));

        // 2. Rotate around Y ring rotates cam.rotation_deg and cam.pose.target
        s.set_gizmo_mode(GizmoMode::Rotate);
        let (_, rframe) = s.active_gizmo_frame().expect("walk camera rotate gizmo");
        let ring = rframe.ring_points(1);
        let p0 = crate::gizmo::project_world_point(ring[4], cam, &proj, s.viewport_size)
            .expect("ring p0");
        let p1 = crate::gizmo::project_world_point(ring[14], cam, &proj, s.viewport_size)
            .expect("ring p1");

        s.outgoing_events.clear();
        s.pointer_down(p0[0], p0[1], 0, false, false, false);
        assert_eq!(s.active_gizmo, Some(GizmoHandle::RotateY));
        s.pointer_move(p1[0], p1[1], false, false);
        s.pointer_up(p1[0], p1[1], true);

        let rotated = &s
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .expect("doc")
            .cameras[1];
        assert!(
            rotated.rotation_deg[1].abs() > 5.0,
            "walk camera yaw should rotate: {:?}",
            rotated.rotation_deg
        );
        assert!(
            rotated.pose.target[0].abs() > 0.3,
            "walk camera target must rotate around position: {:?}",
            rotated.pose.target
        );
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::LayerTransformCommitted {
                id,
                rotation_euler: Some(euler),
                ..
            } if id == "cam-walk-1" && euler[1].abs() > 5.0
        )));
    }

    #[test]
    fn pick_3d_terrain_point_and_batch_heights_hit_raised_peak_and_respect_holes() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.active_board.camera = CameraPose {
            position: [0.0, 25.0, 50.0],
            target: [0.0, 25.0, 0.0],
        };
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(800.0, 600.0);

        // 4x4 grid spanning [-20, 20] with a 35m peak at center
        let cols = 5_usize;
        let mut positions = Vec::with_capacity(cols * cols);
        for r in 0..cols {
            let z = (r as f32 / 4.0 - 0.5) * 40.0;
            for c in 0..cols {
                let x = (c as f32 / 4.0 - 0.5) * 40.0;
                let y = if r == 2 && c == 2 { 35.0 } else { 0.0 };
                positions.push([x, y, z]);
            }
        }
        let collider = TerrainHeightfieldCollider::from_positions(
            "terrain-peak".to_owned(),
            40.0,
            40.0,
            4,
            &positions,
            Vec::new(),
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("collider");
        s.sync_terrain_colliders(1, vec![collider]);

        // Screen center ray goes horizontally at y=25 toward the 35m central peak
        let hit = s
            .pick_3d_terrain_point(400.0, 300.0, false)
            .expect("center horizontal ray must hit raised terrain peak");
        assert!(
            hit[1] > 23.0 && hit[1] < 27.0,
            "expected hit near y=25 on peak slope, got {hit:?}"
        );
        let sampled = s.sample_3d_terrain_heights(&[0.0, 0.0, 100.0, 100.0], false);
        assert_eq!(sampled.len(), 2);
        assert!((sampled[0] - 35.0).abs() < 1e-3);
        assert!(sampled[1].is_nan());
    }

    #[test]
    fn steep_cliff_surface_point_normal_bias_prevents_penetration() {
        let doc = sample_doc(SceneView::Scene);
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        // 4-segment 16m x 16m grid (4m cell width):
        // Column 0..=1: plateau at y = 32m
        // Column 1 -> 2: 32m drop over 4m -> tan(theta) = 8.0 -> theta = 82.87° (> 75° extreme cliff!)
        // Column 2 -> 3: steep V-ravine rising back to y = 32m at column 3!
        let cols = 5_usize;
        let col_heights = [32.0_f32, 32.0, 0.0, 32.0, 32.0];
        let mut positions = Vec::with_capacity(cols * cols);
        for r in 0..cols {
            let z = (r as f32 / 4.0 - 0.5) * 16.0;
            for (c, &y) in col_heights.iter().enumerate() {
                let x = (c as f32 / 4.0 - 0.5) * 16.0;
                positions.push([x, y, z]);
            }
        }
        let collider = TerrainHeightfieldCollider::from_positions(
            "terrain-cliff-83deg".to_owned(),
            16.0,
            16.0,
            4,
            &positions,
            Vec::new(),
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("cliff collider");

        // Mid-cliff point at x = -2.0 (between x=-4 at y=32 and x=0 at y=0), z = 0.0:
        let (wy, wn) = collider
            .sample_world_height_and_normal(-2.0, 0.0, false)
            .expect("82.87deg cliff sample");
        assert!((wy - 16.0).abs() < 1e-3);
        // Slope angle theta = atan(8) ≈ 82.87° -> nx ≈ 8 / sqrt(65) ≈ 0.9923, ny ≈ 1 / sqrt(65) ≈ 0.1240
        assert!(
            wn[0] > 0.98 && wn[1] > 0.10 && wn[1] < 0.16 && wn[2].abs() < 1e-4,
            "expected outward +X normal on 82.87deg cliff, got {wn:?}"
        );

        s.sync_terrain_colliders(1, vec![collider]);
        let bias = 0.25_f32;
        // Sample:
        // 0: mid-cliff (-2.0, 0.0)
        // 1: V-ravine bottom near x = -0.05 (where +X normal shift crosses x=0 onto the rising opposite wall!)
        // 2: off-terrain (99.0, 99.0)
        let pts =
            s.sample_3d_terrain_surface_points(&[-2.0, 0.0, -0.05, 0.0, 99.0, 99.0], bias, false);
        assert_eq!(pts.len(), 12);

        // 0: mid-cliff shifts outward in +X by ~0.248m and stays strictly above cliff surface at shifted X!
        let (px0, py0, pz0, gy0) = (pts[0], pts[1], pts[2], pts[3]);
        assert!((gy0 - 16.0).abs() < 1e-3);
        assert!(
            px0 > -2.0 + 0.24,
            "must shift outward from 83deg cliff: px0={px0}"
        );
        assert!(pz0.abs() < 1e-4);
        let h_at_px0 = s.sample_3d_terrain_heights(&[px0, pz0], false)[0];
        assert!(
            py0 > h_at_px0 + 1.5,
            "normal-biased point ({px0}, {py0}) must clear steep cliff height {h_at_px0}"
        );

        // 1: V-ravine bottom anti-penetration guard keeps py1 strictly above the rising opposite wall!
        let (px1, py1, pz1) = (pts[4], pts[5], pts[6]);
        let h_at_px1 = s.sample_3d_terrain_heights(&[px1, pz1], false)[0];
        assert!(
            py1 >= h_at_px1 + bias * 0.49,
            "ravine bottom normal shift must not penetrate opposite cliff wall: py1={py1}, h={h_at_px1}"
        );

        // 2: off-terrain yields NaN
        assert!(pts[8].is_nan() && pts[9].is_nan() && pts[10].is_nan() && pts[11].is_nan());
    }

    #[test]
    fn should_emit_telemetry_gates_500ms_window_and_updates_fps_every_frame() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Scene),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );

        assert!(s.should_emit_telemetry(0.0));
        s.step_frame_with_telemetry(0.0, FrameTelemetryInput::default());
        assert_eq!(
            s.outgoing_events
                .iter()
                .filter(|e| matches!(e, CanvasEvent::TelemetryUpdated { .. }))
                .count(),
            1
        );
        assert_eq!(s.last_telemetry_ms, 0.0);
        assert_eq!(s.fps_frames, 1);

        s.outgoing_events.clear();
        assert!(!s.should_emit_telemetry(16.0));
        s.step_frame_with_telemetry(
            16.0,
            FrameTelemetryInput {
                fps_override: Some(59.0),
                ..Default::default()
            },
        );
        assert!(s.outgoing_events.is_empty());
        assert_eq!(s.fps_frames, 2);
        assert_eq!(s.current_fps, 59.0);

        assert!(!s.should_emit_telemetry(250.0));
        s.step_frame_with_telemetry(250.0, FrameTelemetryInput::default());
        assert!(s.outgoing_events.is_empty());
        assert_eq!(s.fps_frames, 3);

        assert!(s.should_emit_telemetry(501.0));
        s.step_frame_with_telemetry(501.0, FrameTelemetryInput::default());
        assert_eq!(
            s.outgoing_events
                .iter()
                .filter(|e| matches!(e, CanvasEvent::TelemetryUpdated { .. }))
                .count(),
            1
        );
        assert_eq!(s.last_telemetry_ms, 501.0);
        assert_eq!(s.fps_frames, 0);
        assert!(s.current_fps > 0.0);

        s.outgoing_events.clear();
        assert!(s.should_emit_telemetry(100.0));
        s.step_frame_with_telemetry(100.0, FrameTelemetryInput::default());
        assert_eq!(
            s.outgoing_events
                .iter()
                .filter(|e| matches!(e, CanvasEvent::TelemetryUpdated { .. }))
                .count(),
            1
        );
        assert_eq!(s.last_telemetry_ms, 100.0);
    }

    #[test]
    fn sky_allow_pick_emits_hover_enter_and_leave_for_standalone_and_embedded_scenes() {
        // 1. Embedded 3D board: allow_pick=false -> no sky hover; allow_pick=true -> __sky__ hover enter/leave
        let mut doc = embedded_board_doc(false, true);
        if let Some(twin_doc) = doc
            .active_board
            .layers
            .iter_mut()
            .find_map(|l| l.twin_scene.as_deref_mut())
            .and_then(|b| b.twin_scene_doc.as_mut())
        {
            twin_doc.sky.allow_pick = false;
        }
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let (_, _, sub_rect) = find_embedded_twin(
            &s.doc,
            Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0)),
            s.last_transform,
        )
        .expect("embedded twin rect");
        let sky_x = sub_rect.left() + sub_rect.width() * 0.5;
        let sky_y = sub_rect.top() + sub_rect.height() * 0.08;
        let bldg_x = sub_rect.center().x;
        let bldg_y = sub_rect.center().y;

        s.pointer_move(sky_x, sky_y, false, false);
        assert_eq!(s.embedded.hovered_node_id, None);
        assert!(!s.outgoing_events.iter().any(
            |e| matches!(e, CanvasEvent::ObjectHoverEnter { node_id, .. } if node_id == "__sky__")
        ));

        // Enable sky.allow_pick and hover sky -> building -> sky
        if let Some(twin_doc) = s
            .doc
            .active_board
            .layers
            .iter_mut()
            .find_map(|l| l.twin_scene.as_deref_mut())
            .and_then(|b| b.twin_scene_doc.as_mut())
        {
            twin_doc.sky.allow_pick = true;
        }
        s.outgoing_events.clear();
        s.pointer_move(sky_x, sky_y, false, false);
        assert_eq!(s.embedded.hovered_node_id.as_deref(), Some("__sky__"));
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverEnter { node_id, .. } if node_id == "__sky__"
        )));

        s.outgoing_events.clear();
        s.pointer_move(bldg_x, bldg_y, false, false);
        assert_eq!(
            s.embedded.hovered_node_id.as_deref(),
            Some("target-bldg-main")
        );
        assert!(s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverLeave { node_id, .. } if node_id == "__sky__"
        )));

        // 2. Standalone 3D scene in Published mode: allow_pick=true emits __sky__ hover enter & leave
        let mut standalone = sample_doc(SceneView::Scene);
        standalone.mode = RenderMode::Published;
        let mut twin_doc = digitaltwin_scene::TwinSceneDocument::default();
        twin_doc.sky.allow_pick = true;
        standalone.active_board.twin_scene_doc = Some(twin_doc);
        let mut s2 =
            TwinSurfaceState::new(standalone, FxHashMap::default(), FxHashMap::default(), 0.0);
        s2.sync_viewport_size(800.0, 600.0);
        s2.pointer_move(400.0, 40.0, false, false);
        assert_eq!(s2.scene_hovered_node_id.as_deref(), Some("__sky__"));
        assert!(s2.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverEnter { node_id, .. } if node_id == "__sky__"
        )));
        s2.outgoing_events.clear();
        s2.pointer_leave();
        assert_eq!(s2.scene_hovered_node_id, None);
        assert!(s2.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::ObjectHoverLeave { node_id, .. } if node_id == "__sky__"
        )));
    }

    #[test]
    fn embedded_vertical_focus_crossing_via_fly_to_emits_dtev_during_paint_surface_2d() {
        let mut doc = embedded_board_doc(false, true);
        doc.mode = RenderMode::Published;
        if let Some(twin_board) = doc
            .active_board
            .layers
            .iter_mut()
            .find_map(|l| l.twin_scene.as_deref_mut())
        {
            twin_board.camera = CameraPose {
                position: [0.0, 26.0, 22.0],
                target: [0.0, 1.0, 0.0],
            };
            if let Some(twin_doc) = twin_board.twin_scene_doc.as_mut() {
                let cam = &mut twin_doc.cameras[0];
                cam.pose = twin_board.camera;
                cam.camera_distance_check = true;
                cam.presets = vec![digitaltwin_scene::TwinCameraPresetView {
                    id: "p-mid".to_owned(),
                    name: "Mid".to_owned(),
                    position: [0.0, 12.0, 22.0],
                    target: [0.0, 1.0, 0.0],
                    duration_sec: 0.25,
                    ..digitaltwin_scene::TwinCameraPresetView::default()
                }];
                twin_doc
                    .interactions
                    .push(digitaltwin_scene::TwinInteractionRule {
                        id: "rule-near-20".to_owned(),
                        trigger: "cameraFocusNearVertical".to_owned(),
                        target_node_id: Some("cam-main".to_owned()),
                        trigger_threshold: Some(20.0),
                        ..Default::default()
                    });
            }
        }
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let mut cam2d = bevy::prelude::Camera::default();
        let mut egui_ctx = bevy_egui::EguiContext::default();
        let mut egui_out = bevy_egui::EguiFullOutput::default();
        // Frame 1 at y=26 establishes baseline without emitting.
        crate::overlay2d::paint_surface_2d(
            &mut s,
            1280.0,
            720.0,
            1.0,
            16.0,
            0.0,
            &[],
            None,
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_out,
        );
        if let Some(out) = egui_out.0.as_mut() {
            out.textures_delta.clear();
        }
        assert!(!s.outgoing_events.iter().any(|e| matches!(
            e,
            CanvasEvent::CameraFocusNearVertical { .. }
                | CanvasEvent::CameraFocusFarVertical { .. }
        )));
        s.outgoing_events.clear();

        s.fly_to_camera_preset("cam-main", "p-mid", Some(0.25))
            .expect("fly_to p-mid");
        let mut near_events = Vec::new();
        for step in 1..=16 {
            s.step_camera_frame(0.02, [1280.0, 720.0]);
            crate::overlay2d::paint_surface_2d(
                &mut s,
                1280.0,
                720.0,
                1.0,
                16.0 + f64::from(step) * 20.0,
                0.0,
                &[],
                None,
                &mut cam2d,
                &mut egui_ctx,
                &mut egui_out,
            );
            if let Some(out) = egui_out.0.as_mut() {
                out.textures_delta.clear();
            }
            for ev in s.outgoing_events.drain(..) {
                if let CanvasEvent::CameraFocusNearVertical {
                    distance_m,
                    prev_distance_m,
                    ..
                } = ev
                {
                    near_events.push((distance_m, prev_distance_m));
                }
            }
        }
        assert!(
            near_events
                .iter()
                .any(|(d, p)| *d <= 20.0 && p.is_some_and(|pv| pv > 20.0)),
            "expected crossing 20m during embedded fly-to, got {near_events:?}"
        );
    }

    #[test]
    fn map3d_point_in_node_excludes_geojson_polygon_holes() {
        let mut node = TwinSceneNode {
            id: "map3d-donut".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::PolygonPlane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 8.0,
                height: 0.2,
                depth: 8.0,
                subdivisions: 4,
                polygon_points: vec![[-4.0, -4.0], [4.0, -4.0], [4.0, 4.0], [-4.0, 4.0]],
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: true,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..Default::default()
        };
        node.extra_props.insert(
            "mapPolygonHoles".to_owned(),
            TwinPropValue::FloatList(vec![0.0, 4.0, -1.5, -1.5, 1.5, -1.5, 1.5, 1.5, -1.5, 1.5]),
        );

        assert!(
            TwinSurfaceState::point_in_map3d_node_local_xz(&node, 2.75, 0.0),
            "solid annulus ring should hit"
        );
        assert!(
            !TwinSurfaceState::point_in_map3d_node_local_xz(&node, 0.0, 0.0),
            "inner lake hole must NOT hit"
        );
        assert!(
            !TwinSurfaceState::point_in_map3d_node_local_xz(&node, 6.0, 0.0),
            "exterior point must NOT hit"
        );
    }

    #[test]
    fn clicking_camera_gizmo_or_model_inside_100m_ao_region_and_terrain_valley_succeeds() {
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Editor;
        doc.active_board.camera = CameraPose {
            position: [0.0, 12.0, 26.0],
            target: [0.0, 2.0, 0.0],
        };

        let make_3d_layer = |id: &str, preset: &str, center: [f32; 3], size: [f32; 3]| LayerNode {
            id: id.to_owned(),
            name: id.to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some(preset.to_owned()),
            center,
            size,
            color: [0.8, 0.8, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        // 1. Add a 100x100x100 `AO区域` paired layer + node enclosing the entire scene at [0, 0, 0].
        doc.active_board.layers.push(make_3d_layer(
            "layer-ao-100",
            "3d-scene-ao-region",
            [0.0, 0.0, 0.0],
            [100.0, 100.0, 100.0],
        ));

        // 2. Add a 60x60 `Terrain` whose outer ring rises to y=35m (so its coarse AABB is 60x35x60!),
        //    while its central valley sits at y=0m.
        doc.active_board.layers.push(make_3d_layer(
            "layer-terrain-basin",
            "3d-terrain",
            [0.0, 17.5, 0.0],
            [60.0, 35.0, 60.0],
        ));

        // 3. Add a selectable building model inside the valley at [4.5, 1.5, 0.0].
        doc.active_board.layers.push(make_3d_layer(
            "layer-valley-bldg",
            "3d-box",
            [4.5, 1.5, 0.0],
            [2.4, 3.0, 2.4],
        ));

        let mut ao_node = TwinSceneNode {
            id: "node-ao-100".to_owned(),
            name: "AO区域".to_owned(),
            kind: TwinNodeKind::Primitive,
            ..Default::default()
        };
        ao_node.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("ao-region".to_owned()),
        );
        ao_node.extra_props.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("layer-ao-100".to_owned()),
        );

        let mut terrain_node = TwinSceneNode {
            id: "node-terrain-basin".to_owned(),
            name: "地形".to_owned(),
            kind: TwinNodeKind::Terrain,
            ..Default::default()
        };
        terrain_node.extra_props.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("layer-terrain-basin".to_owned()),
        );

        let mut bldg_node = TwinSceneNode {
            id: "node-valley-bldg".to_owned(),
            name: "大楼".to_owned(),
            kind: TwinNodeKind::Primitive,
            selectable: true,
            ..Default::default()
        };
        bldg_node.extra_props.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("layer-valley-bldg".to_owned()),
        );

        let main_cam = TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "鸟瞰相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            pose: doc.active_board.camera,
            ..TwinCameraDef::default()
        };
        let walk_cam = TwinCameraDef {
            id: "cam-walk-valley".to_owned(),
            name: "漫游相机".to_owned(),
            kind: TwinCameraKind::Walk,
            pose: CameraPose {
                position: [-2.0, 2.2, 0.0],
                target: [-2.0, 2.2, -8.0],
            },
            ..TwinCameraDef::default()
        };
        let mut twin_doc = digitaltwin_scene::TwinSceneDocument {
            cameras: vec![main_cam, walk_cam],
            nodes: vec![ao_node, terrain_node, bldg_node],
            ..Default::default()
        };
        twin_doc.scene_settings.main_camera_id = Some("cam-main".to_owned());
        doc.active_board.twin_scene_doc = Some(twin_doc);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(800.0, 600.0);

        // Sync coarse world bounds (including 100m AO volume and 35m-tall terrain basin AABB).
        let mut world_bounds = super::HashMap::new();
        world_bounds.insert(
            "node-ao-100".to_owned(),
            NodeWorldBounds {
                center: [0.0, 0.0, 0.0],
                size: [100.0, 100.0, 100.0],
            },
        );
        world_bounds.insert(
            "node-terrain-basin".to_owned(),
            NodeWorldBounds {
                center: [0.0, 17.5, 0.0],
                size: [60.0, 35.0, 60.0],
            },
        );
        world_bounds.insert(
            "node-valley-bldg".to_owned(),
            NodeWorldBounds {
                center: [4.5, 1.5, 0.0],
                size: [2.4, 3.0, 2.4],
            },
        );
        s.sync_node_world_bounds(world_bounds);

        // Build actual heightfield collider where only the back border (r == 0 at z = -30) is 35m tall,
        // while the central valley (`z in -15..30`) is flat at `y = 0`!
        let cols = 5_usize;
        let mut positions = Vec::with_capacity(cols * cols);
        for r in 0..cols {
            let z = (r as f32 / 4.0 - 0.5) * 60.0;
            for c in 0..cols {
                let x = (c as f32 / 4.0 - 0.5) * 60.0;
                let y = if r == 0 { 35.0 } else { 0.0 };
                positions.push([x, y, z]);
            }
        }
        let collider = TerrainHeightfieldCollider::from_positions(
            "node-terrain-basin".to_owned(),
            60.0,
            60.0,
            4,
            &positions,
            Vec::new(),
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("basin collider");
        s.sync_terrain_colliders(1, vec![collider]);

        let cam = s.doc.active_board.camera;
        let proj = s.active_projection_params(s.viewport_size);

        // Click 1: Project `cam-walk-valley` position `[-2.0, 2.2, 0.0]` and click on the 3D canvas.
        let cam_px = crate::gizmo::project_world_point(
            Vec3::new(-2.0, 2.2, 0.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("projected walk gizmo");
        s.outgoing_events.clear();
        s.pointer_down(cam_px[0], cam_px[1], 0, false, false, false);
        s.pointer_up(cam_px[0], cam_px[1], true);
        assert_eq!(
            s.doc.selected_ids,
            vec!["cam-walk-valley".to_owned()],
            "3D cinema camera gizmo click inside 100m AO区域 & terrain valley must select `cam-walk-valley`, got {:?}",
            s.doc.selected_ids
        );
        assert!(
            s.outgoing_events.iter().any(|ev| matches!(
                ev,
                CanvasEvent::SelectionChanged { ids } if ids == &vec!["cam-walk-valley".to_owned()]
            )),
            "expected SelectionChanged([cam-walk-valley]), got {:?}",
            s.outgoing_events
        );

        // Click 2: Project `layer-valley-bldg` center `[4.5, 1.5, 0.0]` and click on the 3D canvas.
        let bldg_px = crate::gizmo::project_world_point(
            Vec3::new(4.5, 1.5, 0.0),
            cam,
            &proj,
            s.viewport_size,
        )
        .expect("projected valley building");
        s.outgoing_events.clear();
        s.pointer_down(bldg_px[0], bldg_px[1], 0, false, false, false);
        s.pointer_up(bldg_px[0], bldg_px[1], true);
        assert_eq!(
            s.doc.selected_ids,
            vec!["layer-valley-bldg".to_owned()],
            "building click inside 100m AO区域 & terrain valley must select `layer-valley-bldg`, got {:?}",
            s.doc.selected_ids
        );
    }

    #[test]
    fn board_2d_move_and_resize_emit_red_guides_distance_lines_and_respect_visibility() {
        let (bc, bs) = board_rect_to_world(
            Rect2D::new(200.0, 150.0, 300.0, 200.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-guides".into(),
                name: "2D Guides Board".into(),
                view: SceneView::Board,
                layers: vec![LayerNode {
                    id: "card-1".into(),
                    name: "Card 1".into(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::Shape,
                    preset_id: None,
                    center: bc,
                    size: bs,
                    color: [0.2, 0.5, 0.9],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                ..BoardLayerStack::default()
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["card-1".into()],
            show_grid: false,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let transform = s.recompute_transform(false);

        // 1. Move drag on 2D board populates red guides, distance lines, X:...,Y:... HUD & hud_rect.
        let vp_rect = transform.board_rect_to_viewport(Rect2D::new(200.0, 150.0, 300.0, 200.0));
        s.pointer_down(
            vp_rect.center_x(),
            vp_rect.center_y(),
            0,
            false,
            false,
            false,
        );
        s.pointer_move(
            vp_rect.center_x() + 20.0,
            vp_rect.center_y() + 10.0,
            false,
            false,
        );
        assert!(
            s.overlay
                .snap_guides
                .iter()
                .any(|g| g.axis == digitaltwin_scene::SnapAxis::X)
        );
        assert!(
            s.overlay
                .snap_guides
                .iter()
                .any(|g| g.axis == digitaltwin_scene::SnapAxis::Y)
        );
        assert!(!s.overlay.snap_distance_lines.is_empty());
        assert!(
            s.overlay
                .hud_text
                .as_deref()
                .is_some_and(|t| t.starts_with("X:") && t.contains(",Y:"))
        );
        assert!(s.overlay.hud_rect.is_some());

        // 2. Pointer up clears guides, distance lines, HUD text, and hud_rect.
        s.pointer_up(vp_rect.center_x() + 20.0, vp_rect.center_y() + 10.0, true);
        assert!(s.overlay.snap_guides.is_empty());
        assert!(s.overlay.snap_distance_lines.is_empty());
        assert!(s.overlay.hud_text.is_none());
        assert!(s.overlay.hud_rect.is_none());

        // 3. Resize drag emits W:...,H:... HUD and guides for active resize edge.
        let after_rect = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        let after_vp = transform.board_rect_to_viewport(after_rect);
        s.pointer_down(
            after_vp.right(),
            after_vp.center_y(),
            0,
            false,
            false,
            false,
        );
        s.pointer_move(after_vp.right() + 30.0, after_vp.center_y(), false, false);
        assert!(
            s.overlay
                .snap_guides
                .iter()
                .any(|g| g.axis == digitaltwin_scene::SnapAxis::X)
        );
        assert!(
            s.overlay
                .snap_guides
                .iter()
                .all(|g| g.axis != digitaltwin_scene::SnapAxis::Y)
        );
        assert!(
            s.overlay
                .hud_text
                .as_deref()
                .is_some_and(|t| t.starts_with("W:") && t.contains(",H:"))
        );
        s.pointer_up(after_vp.right() + 30.0, after_vp.center_y(), true);

        // 4. Custom ruler guide snapping works when guides are visible, and hiding hides guides.
        let snap_target_rect = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        let target_x = (snap_target_rect.x + 15.0).round();
        s.set_2d_guides(true, &[target_x], &[]);
        let snap_vp = transform.board_rect_to_viewport(snap_target_rect);
        s.pointer_down(
            snap_vp.center_x(),
            snap_vp.center_y(),
            0,
            false,
            false,
            false,
        );
        s.pointer_move(
            snap_vp.center_x() + 13.0 * transform.scale_x,
            snap_vp.center_y(),
            false,
            false,
        );
        let snapped_now = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        assert!((snapped_now.x - target_x).abs() < 1.0);
        s.set_2d_guides(false, &[target_x], &[]);
        assert!(s.overlay.snap_guides.is_empty());
        assert!(s.overlay.snap_distance_lines.is_empty());
        s.pointer_move(
            snap_vp.center_x() + 25.0 * transform.scale_x,
            snap_vp.center_y(),
            false,
            false,
        );
        assert!(s.overlay.snap_guides.is_empty());
        assert!(s.overlay.snap_distance_lines.is_empty());
        s.pointer_up(
            snap_vp.center_x() + 25.0 * transform.scale_x,
            snap_vp.center_y(),
            true,
        );
    }

    #[test]
    fn board_2d_shift_drag_locks_single_axis_without_perpendicular_drift() {
        let orig_rect = Rect2D::new(200.0, 150.0, 300.0, 200.0);
        let (bc, bs) = board_rect_to_world(orig_rect, 0.0, 0.1, 1920.0, 1080.0);
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-shift-lock".into(),
                name: "Shift Lock Board".into(),
                view: SceneView::Board,
                layers: vec![LayerNode {
                    id: "card-1".into(),
                    name: "Card 1".into(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::Shape,
                    preset_id: None,
                    center: bc,
                    size: bs,
                    color: [0.2, 0.5, 0.9],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                ..BoardLayerStack::default()
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["card-1".into()],
            show_grid: false,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let transform = s.recompute_transform(false);
        // Place a horizontal custom guide 3px below orig_rect.y (inside snap threshold) to verify
        // perpendicular snapping cannot drift the locked Y coordinate while Shift is held.
        s.set_2d_guides(true, &[], &[orig_rect.y + 3.0]);

        let vp = transform.board_rect_to_viewport(orig_rect);
        // Press on the selected widget, then hold Shift during move to lock to a single axis
        // (matching Shift-click toggle semantics on pointer_down).
        s.pointer_down(vp.center_x(), vp.center_y(), 0, false, false, false);
        s.pointer_move(vp.center_x() + 60.0, vp.center_y() + 18.0, true, false);
        let locked_rect = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        assert!(
            locked_rect.x > orig_rect.x + 10.0,
            "X must move freely when horizontal Shift lock engages, got {}",
            locked_rect.x
        );
        assert!(
            (locked_rect.y - orig_rect.y).abs() < 0.5,
            "Y must remain locked at {} despite snap target, got {}",
            orig_rect.y,
            locked_rect.y
        );

        // Releasing Shift mid-drag unlocks free 2D movement.
        s.pointer_move(vp.center_x() + 60.0, vp.center_y() + 40.0, false, false);
        let unlocked_rect = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        assert!(
            unlocked_rect.y > orig_rect.y + 10.0,
            "Y must unlock after releasing Shift, got {}",
            unlocked_rect.y
        );
        s.pointer_up(vp.center_x() + 60.0, vp.center_y() + 40.0, true);
    }

    #[cfg(feature = "map2d")]
    #[test]
    fn editor_mode_outline_china_map_drills_on_click_and_moves_on_drag() {
        use digitaltwin_scene::{WidgetCategory, WidgetConfig, WidgetStyle};

        let orig_rect = Rect2D::new(200.0, 120.0, 800.0, 500.0);
        let (bc, bs) = board_rect_to_world(orig_rect, 0.0, 1.0, 1920.0, 1080.0);
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::default(),
            active_board: BoardLayerStack {
                id: "board-map".into(),
                layers: vec![LayerNode {
                    id: "china-ed".into(),
                    name: "中国地图".into(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::Map,
                    preset_id: Some("map-china".into()),
                    center: bc,
                    size: bs,
                    color: [0.15, 0.53, 0.92],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                ..BoardLayerStack::default()
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec![],
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.sync_viewport_size(1280.0, 720.0);
        let transform = s.recompute_transform(false);
        let vp = transform.board_rect_to_viewport(orig_rect);

        // First click when unselected selects the widget without firing a spurious drill click.
        s.last_tick_ms = 100.0;
        s.pointer_down(vp.center_x(), vp.center_y(), 0, false, false, false);
        s.pointer_up(vp.center_x(), vp.center_y(), true);
        assert_eq!(s.doc.selected_ids, vec!["china-ed"]);
        assert!(!s.clicked_this_frame);

        // Second click while selected triggers outline map click/drill, and a rapid pointer_move
        // before the next frame must NOT overwrite `map2d_click_pos`.
        s.last_tick_ms = 300.0;
        s.pointer_down(vp.center_x(), vp.center_y(), 0, false, false, false);
        s.pointer_up(vp.center_x(), vp.center_y(), true);
        assert!(s.clicked_this_frame);
        assert!(s.map2d_double_clicked_this_frame);
        assert_eq!(s.overlay.hovered_id.as_deref(), Some("china-ed"));
        s.pointer_move(10.0, 10.0, false, false);
        assert_eq!(s.map2d_click_pos, Some([vp.center_x(), vp.center_y()]));

        // Dragging moves the widget without firing a click.
        s.clicked_this_frame = false;
        s.map2d_double_clicked_this_frame = false;
        s.map2d_click_pos = None;
        s.last_tick_ms = 900.0;
        s.pointer_down(vp.center_x(), vp.center_y(), 0, false, false, false);
        s.pointer_move(vp.center_x() + 50.0, vp.center_y() + 20.0, false, false);
        s.pointer_up(vp.center_x() + 50.0, vp.center_y() + 20.0, true);
        assert!(
            !s.clicked_this_frame,
            "dragging outline map must not fire drill click"
        );
        let moved_rect = layer_rect_on_board(&s.doc.active_board.layers[0], 1920.0, 1080.0);
        assert!(
            moved_rect.x > orig_rect.x + 10.0,
            "dragging outline map must move widget"
        );
    }

    #[test]
    fn runtime_layer_hit_respects_media_foreshortening_outside_controls_and_mouse_through() {
        let make_media_layer = |id: &str, rect: Rect2D, rotate_y: f32, mouse_through: bool| {
            let (center, size) = board_rect_to_world(rect, 0.0, 1.0, 1920.0, 1080.0);
            LayerNode {
                id: id.into(),
                name: id.into(),
                group_id: None,
                parent_id: None,
                category: digitaltwin_scene::WidgetCategory::Media,
                preset_id: Some("media-image".into()),
                center,
                size,
                color: [1.0, 1.0, 1.0],
                hidden: false,
                locked: false,
                style: digitaltwin_scene::WidgetStyle {
                    rotate_y_deg: rotate_y,
                    ..digitaltwin_scene::WidgetStyle::default()
                },
                widget_config: digitaltwin_scene::WidgetConfig {
                    mouse_through,
                    ..digitaltwin_scene::WidgetConfig::default()
                },
                has_chart: false,
                twin_scene: None,
                node_ext: None,
            }
        };

        let base_rect = Rect2D::new(400.0, 300.0, 400.0, 200.0);
        let top_foreshortened = make_media_layer("top-rot", base_rect, 60.0, false);
        let bottom_car = make_media_layer("bot-car", base_rect, 0.0, false);
        let mut outside_car = make_media_layer(
            "out-car",
            Rect2D::new(1100.0, 300.0, 300.0, 200.0),
            0.0,
            false,
        );
        outside_car.preset_id = Some("media-carousel".into());
        let under_outside = make_media_layer(
            "under-outside",
            Rect2D::new(1000.0, 260.0, 500.0, 280.0),
            0.0,
            false,
        );
        let mt_cover = make_media_layer("mt-cover", base_rect, 0.0, true);

        let doc = CanvasDocument {
            mode: RenderMode::Published,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-media-hit".into(),
                name: "Board".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: digitaltwin_scene::BoardSettings::default(),
                layers: vec![
                    bottom_car,
                    top_foreshortened,
                    mt_cover,
                    under_outside,
                    outside_car,
                ],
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

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        s.media.insert(
            "bot-car".into(),
            Media {
                kind: digitaltwin_media::MediaKind::Carousel,
                src_urls: vec!["a.png".into(), "b.png".into()],
                ..Media::default()
            },
        );
        s.media.insert(
            "top-rot".into(),
            Media {
                kind: digitaltwin_media::MediaKind::Image,
                src_urls: vec!["top.png".into()],
                ..Media::default()
            },
        );
        s.media.insert(
            "out-car".into(),
            Media {
                kind: digitaltwin_media::MediaKind::Carousel,
                arrows: digitaltwin_media::Arrows::Always,
                button_position: digitaltwin_media::ButtonPosition::Outside,
                indicator_enabled: true,
                button_width: 30.0,
                button_height: 12.0,
                src_urls: vec!["a.png".into(), "b.png".into()],
                ..Media::default()
            },
        );
        s.sync_viewport_size(1920.0, 1080.0);
        let _ = s.recompute_transform(false);

        // Center hits top-rot (mt-cover is mouse_through so skipped; bot-car is occluded).
        assert_eq!(s.runtime_layer_at(600.0, 400.0), Some("top-rot"));
        // Right foreshortened margin (top-rot has cos(60°)=0.5 -> drawn x in [500, 700]): x=760 passes through to bot-car.
        assert_eq!(s.runtime_layer_at(760.0, 400.0), Some("bot-car"));
        // Outside right arrow of out-car (rect x=[1100,1400], arrow size=30 -> cx=1400+21=1421) hits out-car over under-outside.
        assert_eq!(s.runtime_layer_at(1421.0, 400.0), Some("out-car"));
        // Non-arrow region of under-outside still hits under-outside.
        assert_eq!(s.runtime_layer_at(1030.0, 300.0), Some("under-outside"));
    }

    #[test]
    fn foreboard_over_3d_scene_handles_hover_click_drag_cancel_and_media_zoom() {
        use digitaltwin_scene::board_rect_to_world;
        use digitaltwin_scene::geometry::Rect2D;

        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Preview;

        let (btn_center, btn_size) = board_rect_to_world(
            Rect2D::new(100.0, 100.0, 220.0, 80.0),
            0.0,
            1.0,
            1920.0,
            1080.0,
        );
        let (img_center, img_size) = board_rect_to_world(
            Rect2D::new(500.0, 100.0, 240.0, 160.0),
            0.0,
            1.0,
            1920.0,
            1080.0,
        );

        let fore_btn = LayerNode {
            id: "fore-nav-btn".into(),
            name: "切换到看板2".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Text,
            preset_id: Some("text-single".into()),
            center: btn_center,
            size: btn_size,
            color: [0.05, 0.53, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let fore_img = LayerNode {
            id: "fore-zoom-img".into(),
            name: "前景图片".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Media,
            preset_id: Some("media-image".into()),
            center: img_center,
            size: img_size,
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        doc.foreboard = Some(BoardLayerStack {
            id: "fore-1".into(),
            name: "前景看板".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![fore_btn, fore_img],
            twin_scene_doc: None,
        });

        let mut surface =
            TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        surface.media.insert(
            "fore-zoom-img".into(),
            Media {
                kind: digitaltwin_media::MediaKind::Image,
                allow_zoom: true,
                src_urls: vec!["hero.png".into()],
                ..Media::default()
            },
        );
        surface.sync_viewport_size(1920.0, 1080.0);
        let _ = surface.recompute_transform(false);

        // 1) Hover enters and leaves the foreboard button over a 3D SceneView::Scene board.
        surface.pointer_move(200.0, 140.0, false, false);
        surface.pointer_move(20.0, 20.0, false, false);

        // 2) Clean click emits layer-click without initiating 3D camera orbit.
        surface.pointer_move(200.0, 140.0, false, false);
        surface.pointer_down(200.0, 140.0, 0, false, false, false);
        assert!(
            surface.gesture.is_none(),
            "foreboard click must not start 3D orbit drag"
        );
        surface.pointer_up(200.0, 140.0, true);

        // 3) Drag >6px cancels runtime_press so no extra layer-click fires on pointer_up.
        surface.pointer_down(200.0, 140.0, 0, false, false, false);
        surface.pointer_move(220.0, 140.0, false, false);
        surface.pointer_up(220.0, 140.0, true);

        let events: Vec<_> = surface
            .outgoing_events
            .iter()
            .filter_map(|ev| match ev {
                CanvasEvent::WidgetInteraction { layer_id, kind, .. } => {
                    Some((layer_id.as_str(), kind.as_str()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            events,
            [
                ("fore-nav-btn", "layer-mouseenter"),
                ("fore-nav-btn", "layer-mouseleave"),
                ("fore-nav-btn", "layer-mouseenter"),
                ("fore-nav-btn", "layer-click"),
            ]
        );

        // 4) media_zoom_hit finds click-zoomable media residing on foreboard (`DEF-BOARD-08`).
        assert_eq!(
            surface.media_zoom_hit(600.0, 180.0).as_deref(),
            Some("fore-zoom-img")
        );
    }

    #[test]
    fn def_twin_07_16_17_walk_pointer_lock_hybrid25d_pitch_and_child_selection_exclusive() {
        // 1. DEF-TWIN-16: active_camera_requests_pointer_lock returns true for both Fps and Walk
        let mut doc = sample_doc(SceneView::Scene);
        doc.mode = RenderMode::Preview;
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.scene_settings.main_camera_id = Some("cam-walk".into());
        twin.cameras.push(TwinCameraDef {
            id: "cam-walk".into(),
            name: "漫游".into(),
            kind: TwinCameraKind::Walk,
            pose: CameraPose {
                position: [0.0, 2.0, 10.0],
                target: [0.0, 2.0, 0.0],
            },
            collision: Some(digitaltwin_scene::TwinCameraCollision {
                lock_pointer: true,
                ..Default::default()
            }),
            ..TwinCameraDef::default()
        });
        // DEF-TWIN-07: Hybrid25d clamps camera pitch to [15 deg .. 68 deg]
        twin.scene_settings.scene_mode = digitaltwin_scene::TwinSceneDimensionMode::Hybrid25d;
        twin.scene_settings.child_selection_exclusive = true;
        twin.nodes.push(TwinSceneNode {
            id: "parent-grp".into(),
            name: "父级".into(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        });
        twin.nodes.push(TwinSceneNode {
            id: "child-mesh".into(),
            name: "子级".into(),
            kind: TwinNodeKind::GltfModel,
            parent_id: Some("parent-grp".into()),
            visible: true,
            ..TwinSceneNode::default()
        });
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        assert!(
            s.active_camera_requests_pointer_lock(),
            "Walk camera must request pointer lock in Preview mode"
        );

        // Orbit violently downward/upward under Hybrid25d -> pitch stays within [15..68] deg
        s.doc.active_board.twin_scene_doc.as_mut().unwrap().cameras[0].kind =
            TwinCameraKind::ArcRotate;
        s.doc.active_board.camera = CameraPose {
            position: [0.0, 10.0, 10.0],
            target: [0.0, 0.0, 0.0],
        };
        s.orbit_camera(0.0, 5000.0);
        let p = s.doc.active_board.camera.position;
        let t = s.doc.active_board.camera.target;
        let d = [p[0] - t[0], p[1] - t[1], p[2] - t[2]];
        let radius = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
        let beta_deg = (d[1] / radius).clamp(-1.0, 1.0).acos().to_degrees();
        assert!(
            (14.5..=68.5).contains(&beta_deg),
            "Hybrid25d pitch beta must clamp to [15..68] deg, got {beta_deg}"
        );

        // DEF-TWIN-07: child_selection_exclusive replaces parent when child is selected
        let mut selected_ids = vec!["parent-grp".to_owned()];
        let mut primary_id = Some("parent-grp".to_owned());
        TwinSurfaceState::apply_v2_selection_rules(
            s.doc.active_board.twin_scene_doc.as_ref(),
            &mut selected_ids,
            &mut primary_id,
            "child-mesh",
        );
        assert_eq!(
            selected_ids,
            vec!["child-mesh".to_owned()],
            "child_selection_exclusive must evict ancestor when adding child"
        );
    }

    #[test]
    fn patch_3d_nodes_preserves_seq_channels_across_root_embedded_and_compaction() {
        let make_twin_doc = || {
            let mut twin = digitaltwin_scene::TwinSceneDocument::default();
            twin.nodes.push(digitaltwin_scene::TwinSceneNode {
                id: "shared-arm".to_owned(),
                name: "SharedArm".to_owned(),
                kind: digitaltwin_scene::TwinNodeKind::Primitive,
                position: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                visible: true,
                opacity: 1.0,
                ..digitaltwin_scene::TwinSceneNode::default()
            });
            twin.nodes.push(digitaltwin_scene::TwinSceneNode {
                id: "other-node".to_owned(),
                name: "OtherNode".to_owned(),
                kind: digitaltwin_scene::TwinNodeKind::Primitive,
                position: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                visible: true,
                opacity: 1.0,
                ..digitaltwin_scene::TwinSceneNode::default()
            });
            twin
        };

        // Part A: Standalone SceneView::Scene (`embedded_layer_id == None`) with >512 compaction.
        let mut root_doc = sample_doc(SceneView::Scene);
        root_doc.active_board.twin_scene_doc = Some(make_twin_doc());
        let mut s_root =
            TwinSurfaceState::new(root_doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        // seq 1: transform-only patch on "shared-arm"
        assert_eq!(
            s_root.patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "shared-arm".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [1.0, 2.0, 3.0],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 1.0,
                }],
            ),
            Ok(1)
        );
        // seq 2: visibility-only patch on "shared-arm" — must preserve transform_seq == 1!
        assert_eq!(
            s_root.patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "shared-arm".to_owned(),
                    flags: NODE_PATCH_VISIBLE,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: false,
                    opacity: 1.0,
                }],
            ),
            Ok(1)
        );
        let root_patches = s_root.collect_live_node_patches_since(0, None);
        assert_eq!(root_patches.len(), 1);
        assert_eq!(root_patches[0].seq, 2);
        assert_eq!(root_patches[0].transform_seq, 1);
        assert_eq!(root_patches[0].visible_seq, 2);
        assert_eq!(root_patches[0].patch.position, [1.0, 2.0, 3.0]);
        assert!(!root_patches[0].patch.visible);
        assert!(
            s_root
                .collect_live_node_patches_since(0, Some("twin-a"))
                .is_empty()
        );

        // Trigger live_patch_order compaction (>512 rapid updates) on standalone root.
        let mut last_other_seq = 0_u64;
        for step in 1..=600_u32 {
            let x = step as f32;
            let _ = s_root.patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "shared-arm".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [x, 0.0, 0.0],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: false,
                    opacity: 1.0,
                }],
            );
            if step == 300 {
                let _ = s_root.patch_3d_nodes(
                    "",
                    &[NodeLivePatch {
                        node_id: "other-node".to_owned(),
                        flags: NODE_PATCH_POSITION,
                        position: [0.0, x, 0.0],
                        rotation_deg: [0.0; 3],
                        scale: [1.0; 3],
                        visible: true,
                        opacity: 1.0,
                    }],
                );
                last_other_seq = s_root.live_node_patch_seq();
            }
        }
        assert!(
            s_root.live_patch_order.len() <= 512,
            "live_patch_order must compact cleanly"
        );
        let after_compact = s_root.collect_live_node_patches_since(0, None);
        assert_eq!(after_compact.len(), 2);
        assert_eq!(after_compact[0].patch.node_id, "other-node");
        assert_eq!(after_compact[0].seq, last_other_seq);
        assert_eq!(after_compact[1].patch.node_id, "shared-arm");
        assert_eq!(after_compact[1].patch.position, [600.0, 0.0, 0.0]);
        assert_eq!(after_compact[1].visible_seq, 2);
        let incr = s_root.collect_live_node_patches_since(last_other_seq, None);
        assert_eq!(incr.len(), 1);
        assert_eq!(incr[0].patch.node_id, "shared-arm");

        // Part B: Two embedded twins (`Some("twin-a")` and `Some("twin-b")`) sharing node_id "shared-arm".
        let mut board_doc = sample_doc(SceneView::Board);
        for layer_id in ["twin-a", "twin-b"] {
            board_doc
                .active_board
                .layers
                .push(digitaltwin_scene::LayerNode {
                    id: layer_id.to_owned(),
                    name: layer_id.to_owned(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::ThreeD,
                    preset_id: Some("3d-whaletwin".to_owned()),
                    center: [0.0, 0.0, 0.0],
                    size: [4.0, 3.0, 0.1],
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: Some(Box::new(BoardLayerStack {
                        id: layer_id.to_owned(),
                        name: layer_id.to_owned(),
                        view: SceneView::Scene,
                        camera: CameraPose::default(),
                        settings: BoardSettings::default(),
                        layers: Vec::new(),
                        twin_scene_doc: Some(make_twin_doc()),
                    })),
                    node_ext: None,
                });
        }
        let mut s_emb =
            TwinSurfaceState::new(board_doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        // seq 1: twin-a visibility=false; seq 2: twin-b position=[9,8,7]; seq 3: twin-a position=[4,5,6]
        assert_eq!(
            s_emb.patch_3d_nodes(
                "twin-a",
                &[NodeLivePatch {
                    node_id: "shared-arm".to_owned(),
                    flags: NODE_PATCH_VISIBLE,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: false,
                    opacity: 1.0,
                }],
            ),
            Ok(1)
        );
        assert_eq!(
            s_emb.patch_3d_nodes(
                "twin-b",
                &[NodeLivePatch {
                    node_id: "shared-arm".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [9.0, 8.0, 7.0],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 1.0,
                }],
            ),
            Ok(1)
        );
        assert_eq!(
            s_emb.patch_3d_nodes(
                "twin-a",
                &[NodeLivePatch {
                    node_id: "shared-arm".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [4.0, 5.0, 6.0],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: false,
                    opacity: 1.0,
                }],
            ),
            Ok(1)
        );

        let a_patches = s_emb.collect_live_node_patches_since(0, Some("twin-a"));
        assert_eq!(a_patches.len(), 1);
        assert_eq!(a_patches[0].seq, 3);
        assert_eq!(a_patches[0].visible_seq, 1);
        assert_eq!(a_patches[0].transform_seq, 3);
        assert_eq!(a_patches[0].patch.position, [4.0, 5.0, 6.0]);
        assert!(!a_patches[0].patch.visible);

        let b_patches = s_emb.collect_live_node_patches_since(0, Some("twin-b"));
        assert_eq!(b_patches.len(), 1);
        assert_eq!(b_patches[0].seq, 2);
        assert_eq!(b_patches[0].visible_seq, 0);
        assert_eq!(b_patches[0].transform_seq, 2);
        assert_eq!(b_patches[0].patch.position, [9.0, 8.0, 7.0]);
        assert!(b_patches[0].patch.visible);
        assert!(s_emb.collect_live_node_patches_since(0, None).is_empty());
    }

    #[test]
    fn set_2d_guides_returns_false_and_skips_dirty_draw_when_unchanged() {
        let mut s = TwinSurfaceState::new(
            sample_doc(SceneView::Board),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        s.dirty_draw = false;
        assert!(!s.set_2d_guides(true, &[], &[]));
        assert!(!s.dirty_draw);

        assert!(s.set_2d_guides(true, &[100.0, f32::NAN, 240.0], &[80.0]));
        assert!(s.dirty_draw);
        s.dirty_draw = false;

        // Identical finite coordinates (ignoring non-finite entries) must not wake the loop.
        assert!(!s.set_2d_guides(true, &[100.0, f32::INFINITY, 240.0], &[80.0]));
        assert!(!s.dirty_draw);

        // Changing visibility or coordinates must report true and dirty the frame.
        assert!(s.set_2d_guides(false, &[100.0, 240.0], &[80.0]));
        assert!(s.dirty_draw);
    }

    #[test]
    fn build_telemetry_suppresses_low_fps_warning_when_idle_throttled() {
        let s = TwinSurfaceState::new(
            sample_doc(SceneView::Board),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let active_evt = s.build_telemetry_updated_event(&FrameTelemetryInput {
            fps_override: Some(4.5),
            idle_throttled: false,
            ..FrameTelemetryInput::default()
        });
        match active_evt {
            CanvasEvent::TelemetryUpdated { warning_codes, .. } => {
                assert!(warning_codes.contains(&TelemetryWarningCode::LowFps));
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let idle_evt = s.build_telemetry_updated_event(&FrameTelemetryInput {
            fps_override: Some(4.5),
            idle_throttled: true,
            ..FrameTelemetryInput::default()
        });
        match idle_evt {
            CanvasEvent::TelemetryUpdated { warning_codes, .. } => {
                assert!(!warning_codes.contains(&TelemetryWarningCode::LowFps));
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn has_continuous_scene_motion_ignores_inactive_weather_intensities() {
        let mut doc = sample_doc(SceneView::Scene);
        let mut twin = digitaltwin_scene::TwinSceneDocument::default();
        twin.sky.weather.weather_type = digitaltwin_scene::TwinWeatherKind::None;
        twin.sky.weather.rain_intensity = 1.0;
        twin.sky.weather.snow_intensity = 1.0;
        doc.active_board.twin_scene_doc = Some(twin);

        let mut s = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        assert!(!s.has_continuous_scene_motion());

        if let Some(twin) = s.doc.active_board.twin_scene_doc.as_mut() {
            twin.sky.weather.weather_type = digitaltwin_scene::TwinWeatherKind::Rain;
            twin.sky.weather.rain_intensity = 0.0;
        }
        assert!(!s.has_continuous_scene_motion());

        if let Some(twin) = s.doc.active_board.twin_scene_doc.as_mut() {
            twin.sky.weather.rain_intensity = 1.0;
        }
        assert!(s.has_continuous_scene_motion());

        if let Some(twin) = s.doc.active_board.twin_scene_doc.as_mut() {
            twin.sky.weather.weather_type = digitaltwin_scene::TwinWeatherKind::Snow;
            twin.sky.weather.snow_intensity = 1.0;
        }
        assert!(s.has_continuous_scene_motion());
    }
}
