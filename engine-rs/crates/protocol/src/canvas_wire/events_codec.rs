//! Native `DTEV` FlatBuffers event codec (zero JSON payloads).

use flatbuffers::{FlatBufferBuilder, VerifierOptions};

use crate::canvas_event_generated as evt_wire;
use crate::canvas_wire::ProtocolError;

const MAX_BUFFER_BYTES: usize = 16 * 1024 * 1024;

/// Strongly-typed runtime telemetry warning codes emitted in `DTEV` `TelemetryUpdated`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TelemetryWarningCode {
    #[default]
    None,
    DrawCallsExceeded,
    VerticesExceeded,
    TextureSizeExceeded,
    LowFps,
    OriginDistanceExceeded,
    MercatorClamped,
    PrepassDisabled,
    Light3dActive,
    SoftwareRasterizer,
}

/// Strongly-typed 3D plotting E8 diagnostic codes emitted in `DTEV` `PlottingDiagnostic`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PlottingDiagnosticKind {
    #[default]
    None,
    ChineseCommaNormalized,
    DuplicateMarkerKey,
    DegenerateGeometry,
}

/// Strongly-typed F14 animation/particle/light E6 diagnostic codes emitted in `DTEV` `FxDiagnostic`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FxDiagnosticCode {
    #[default]
    None,
    GltfAnimMissingClip,
    GltfAnimInvalidRange,
    ExplodeAnimZeroPivots,
    PathAnimInsufficientWaypoints,
    BuildingAnimNoFloors,
    ParticleInvalidCapacity,
    LightInvalidRange,
    GltfLoadFailed,
}

fn encode_fx_diag_code(code: FxDiagnosticCode) -> evt_wire::FxDiagnosticCode {
    match code {
        FxDiagnosticCode::None => evt_wire::FxDiagnosticCode::None,
        FxDiagnosticCode::GltfAnimMissingClip => evt_wire::FxDiagnosticCode::GltfAnimMissingClip,
        FxDiagnosticCode::GltfAnimInvalidRange => evt_wire::FxDiagnosticCode::GltfAnimInvalidRange,
        FxDiagnosticCode::ExplodeAnimZeroPivots => {
            evt_wire::FxDiagnosticCode::ExplodeAnimZeroPivots
        }
        FxDiagnosticCode::PathAnimInsufficientWaypoints => {
            evt_wire::FxDiagnosticCode::PathAnimInsufficientWaypoints
        }
        FxDiagnosticCode::BuildingAnimNoFloors => evt_wire::FxDiagnosticCode::BuildingAnimNoFloors,
        FxDiagnosticCode::ParticleInvalidCapacity => {
            evt_wire::FxDiagnosticCode::ParticleInvalidCapacity
        }
        FxDiagnosticCode::LightInvalidRange => evt_wire::FxDiagnosticCode::LightInvalidRange,
        FxDiagnosticCode::GltfLoadFailed => evt_wire::FxDiagnosticCode::GltfLoadFailed,
    }
}

fn decode_fx_diag_code(code: evt_wire::FxDiagnosticCode) -> FxDiagnosticCode {
    match code {
        evt_wire::FxDiagnosticCode::GltfAnimMissingClip => FxDiagnosticCode::GltfAnimMissingClip,
        evt_wire::FxDiagnosticCode::GltfAnimInvalidRange => FxDiagnosticCode::GltfAnimInvalidRange,
        evt_wire::FxDiagnosticCode::ExplodeAnimZeroPivots => {
            FxDiagnosticCode::ExplodeAnimZeroPivots
        }
        evt_wire::FxDiagnosticCode::PathAnimInsufficientWaypoints => {
            FxDiagnosticCode::PathAnimInsufficientWaypoints
        }
        evt_wire::FxDiagnosticCode::BuildingAnimNoFloors => FxDiagnosticCode::BuildingAnimNoFloors,
        evt_wire::FxDiagnosticCode::ParticleInvalidCapacity => {
            FxDiagnosticCode::ParticleInvalidCapacity
        }
        evt_wire::FxDiagnosticCode::LightInvalidRange => FxDiagnosticCode::LightInvalidRange,
        evt_wire::FxDiagnosticCode::GltfLoadFailed => FxDiagnosticCode::GltfLoadFailed,
        _ => FxDiagnosticCode::None,
    }
}

fn encode_plotting_diag_kind(kind: PlottingDiagnosticKind) -> evt_wire::PlottingDiagnosticKind {
    match kind {
        PlottingDiagnosticKind::None => evt_wire::PlottingDiagnosticKind::None,
        PlottingDiagnosticKind::ChineseCommaNormalized => {
            evt_wire::PlottingDiagnosticKind::ChineseCommaNormalized
        }
        PlottingDiagnosticKind::DuplicateMarkerKey => {
            evt_wire::PlottingDiagnosticKind::DuplicateMarkerKey
        }
        PlottingDiagnosticKind::DegenerateGeometry => {
            evt_wire::PlottingDiagnosticKind::DegenerateGeometry
        }
    }
}

fn decode_plotting_diag_kind(kind: evt_wire::PlottingDiagnosticKind) -> PlottingDiagnosticKind {
    match kind {
        evt_wire::PlottingDiagnosticKind::ChineseCommaNormalized => {
            PlottingDiagnosticKind::ChineseCommaNormalized
        }
        evt_wire::PlottingDiagnosticKind::DuplicateMarkerKey => {
            PlottingDiagnosticKind::DuplicateMarkerKey
        }
        evt_wire::PlottingDiagnosticKind::DegenerateGeometry => {
            PlottingDiagnosticKind::DegenerateGeometry
        }
        _ => PlottingDiagnosticKind::None,
    }
}

fn encode_warning_code(code: TelemetryWarningCode) -> evt_wire::TelemetryWarningCode {
    match code {
        TelemetryWarningCode::None => evt_wire::TelemetryWarningCode::None,
        TelemetryWarningCode::DrawCallsExceeded => {
            evt_wire::TelemetryWarningCode::DrawCallsExceeded
        }
        TelemetryWarningCode::VerticesExceeded => evt_wire::TelemetryWarningCode::VerticesExceeded,
        TelemetryWarningCode::TextureSizeExceeded => {
            evt_wire::TelemetryWarningCode::TextureSizeExceeded
        }
        TelemetryWarningCode::LowFps => evt_wire::TelemetryWarningCode::LowFps,
        TelemetryWarningCode::OriginDistanceExceeded => {
            evt_wire::TelemetryWarningCode::OriginDistanceExceeded
        }
        TelemetryWarningCode::MercatorClamped => evt_wire::TelemetryWarningCode::MercatorClamped,
        TelemetryWarningCode::PrepassDisabled => evt_wire::TelemetryWarningCode::PrepassDisabled,
        TelemetryWarningCode::Light3dActive => evt_wire::TelemetryWarningCode::Light3dActive,
        TelemetryWarningCode::SoftwareRasterizer => {
            evt_wire::TelemetryWarningCode::SoftwareRasterizer
        }
    }
}

fn decode_warning_code(code: evt_wire::TelemetryWarningCode) -> TelemetryWarningCode {
    match code {
        evt_wire::TelemetryWarningCode::DrawCallsExceeded => {
            TelemetryWarningCode::DrawCallsExceeded
        }
        evt_wire::TelemetryWarningCode::VerticesExceeded => TelemetryWarningCode::VerticesExceeded,
        evt_wire::TelemetryWarningCode::TextureSizeExceeded => {
            TelemetryWarningCode::TextureSizeExceeded
        }
        evt_wire::TelemetryWarningCode::LowFps => TelemetryWarningCode::LowFps,
        evt_wire::TelemetryWarningCode::OriginDistanceExceeded => {
            TelemetryWarningCode::OriginDistanceExceeded
        }
        evt_wire::TelemetryWarningCode::MercatorClamped => TelemetryWarningCode::MercatorClamped,
        evt_wire::TelemetryWarningCode::PrepassDisabled => TelemetryWarningCode::PrepassDisabled,
        evt_wire::TelemetryWarningCode::Light3dActive => TelemetryWarningCode::Light3dActive,
        evt_wire::TelemetryWarningCode::SoftwareRasterizer => {
            TelemetryWarningCode::SoftwareRasterizer
        }
        _ => TelemetryWarningCode::None,
    }
}

/// Layer move entry inside a committed multi-layer drag event.
#[derive(Debug, Clone, PartialEq)]
pub struct LayerMove {
    /// Target layer identifier.
    pub id: String,
    /// Committed world center coordinates.
    pub center: [f32; 3],
}

/// Events streamed from the Bevy canvas runtime back to JS hosts as `DTEV` FlatBuffers.
#[derive(Debug, Clone, PartialEq)]
pub enum CanvasEvent {
    /// Canvas selection changed (empty when deselected).
    SelectionChanged { ids: Vec<String> },
    /// Live drag/resize/rotate preview transform before pointer release.
    LayerTransformPreview {
        id: String,
        center: [f32; 3],
        size: [f32; 3],
        rotation_deg: Option<f32>,
        rotation_euler: Option<[f32; 3]>,
    },
    /// Final committed transform for a single layer.
    LayerTransformCommitted {
        id: String,
        center: [f32; 3],
        size: [f32; 3],
        rotation_deg: Option<f32>,
        rotation_euler: Option<[f32; 3]>,
        label: String,
    },
    /// Final committed transform for multiple selected layers.
    MultiMoveCommitted {
        moves: Vec<LayerMove>,
        label: String,
    },
    /// 3D camera orbit/pan/zoom update.
    CameraChanged {
        position: [f32; 3],
        target: [f32; 3],
        commit: bool,
    },
    /// Artboard screen projection metrics for syncing HTML rulers and zoom badge.
    ViewportChanged {
        origin_x: f32,
        origin_y: f32,
        scale_x: f32,
        scale_y: f32,
        fit_percent: f32,
        zoom_percent: f32,
        zoom_is_fit: bool,
    },
    /// Context menu triggered over canvas or layer.
    ContextMenu {
        client_x: f32,
        client_y: f32,
        layer_id: Option<String>,
    },
    /// Engine frame telemetry.
    Telemetry {
        fps: f32,
        visible_layers: usize,
        total_layers: usize,
    },
    /// Runtime interactive control action (tab click, button click, switch toggle).
    WidgetInteraction {
        layer_id: String,
        kind: String,
        value: String,
    },
    /// Runtime click on a specific chart element (`点击元素` / `数据联动`).
    ChartElementClicked {
        layer_id: String,
        series_index: i32,
        data_index: i32,
        category: String,
        value: Option<f64>,
    },
    /// 3D scene layer/object selection event (`图层选中`).
    LayerSelected {
        layer_id: String,
        node_id: Option<String>,
        ids: Vec<String>,
    },
    /// 3D object primary click event.
    ObjectClicked {
        layer_id: String,
        node_id: String,
        hit_point: Option<[f32; 3]>,
        button: Option<i8>,
        monomer_id: Option<String>,
    },
    /// 3D object pointer hover enter event.
    ObjectHoverEnter {
        layer_id: String,
        node_id: String,
        monomer_id: Option<String>,
    },
    /// 3D object pointer hover leave event.
    ObjectHoverLeave {
        layer_id: String,
        node_id: String,
        monomer_id: Option<String>,
    },
    /// 3D marker clicked event.
    MarkerClicked {
        layer_id: String,
        node_id: String,
        marker_id: String,
        marker_key: Option<String>,
        marker_state: Option<String>,
    },
    /// 3D marker selected event.
    MarkerSelected {
        layer_id: String,
        node_id: String,
        marker_id: String,
        marker_key: Option<String>,
        marker_state: Option<String>,
    },
    /// 3D marker deselected event.
    MarkerDeselected {
        layer_id: String,
        node_id: String,
        marker_id: String,
        marker_key: Option<String>,
    },
    /// Camera moved within node near distance threshold.
    DistanceNear {
        layer_id: String,
        node_id: String,
        distance_m: f32,
    },
    /// Camera moved beyond node far distance threshold.
    DistanceFar {
        layer_id: String,
        node_id: String,
        distance_m: f32,
    },
    /// Node entered active camera frustum.
    FrustumEnter { layer_id: String, node_id: String },
    /// Node exited active camera frustum.
    FrustumExit { layer_id: String, node_id: String },
    /// Extended 3D runtime telemetry & threshold warnings.
    TelemetryUpdated {
        fps: f32,
        visible_layers: usize,
        total_layers: usize,
        draw_calls: u32,
        vertices: u32,
        max_texture_px: u32,
        gpu_tier: String,
        light3d_active: bool,
        origin_distance_m: f32,
        mercator_clamped: bool,
        memory_mb: f32,
        warnings: Vec<String>,
        warning_codes: Vec<TelemetryWarningCode>,
        prepass_active: bool,
        high_cost_fx_count: u8,
    },
    /// Camera fly-to reached target viewpoint preset.
    PresetViewReached {
        camera_id: String,
        preset_id: String,
    },
    /// Walk camera completed patrol path.
    WalkPatrolFinished { camera_id: String },
    /// Pointer lock state changed in FPS/Walk mode.
    PointerLockChanged { camera_id: String, locked: bool },
    /// Plotting E8 diagnostic emitted during malformed coordinate/key/geometry normalization.
    PlottingDiagnostic {
        layer_id: String,
        node_id: String,
        code: PlottingDiagnosticKind,
        message: String,
    },
    /// Animation/particle/light E6 diagnostic emitted from `FxDiagnostics`.
    FxDiagnostic {
        layer_id: String,
        node_id: String,
        code: FxDiagnosticCode,
        message: String,
    },
    /// Camera moved within vertical focus distance threshold (`垂直方向靠近焦点时`).
    CameraFocusNearVertical {
        camera_id: String,
        distance_m: f32,
        prev_distance_m: Option<f32>,
    },
    /// Camera moved beyond vertical focus distance threshold (`垂直方向远离焦点时`).
    CameraFocusFarVertical {
        camera_id: String,
        distance_m: f32,
        prev_distance_m: Option<f32>,
    },
    /// Aggregated binary asset decode progress emitted when hub revision or pending queue changes.
    AssetLoadProgress {
        loading: u32,
        loaded: u32,
        failed: u32,
        revision: u64,
    },
}

fn opt_non_empty(s: Option<&str>) -> Option<String> {
    s.filter(|v| !v.is_empty()).map(str::to_owned)
}

/// Encodes a [`CanvasEvent`] into a `DTEV` FlatBuffer.
#[must_use]
pub fn encode_canvas_event(event: &CanvasEvent) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(256);
    let mut args = evt_wire::CanvasEventSnapshotArgs::default();

    let vec3 = |[x, y, z]: [f32; 3]| evt_wire::EventVec3::new(x, y, z);
    let center_s;
    let size_s;
    let cam_pos_s;
    let cam_target_s;
    let hit_point_s;
    let rot_euler_s;

    match event {
        CanvasEvent::SelectionChanged { ids } => {
            args.kind = evt_wire::EventKind::SelectionChanged;
            let strs: Vec<_> = ids.iter().map(|s| fbb.create_string(s)).collect();
            args.ids = Some(fbb.create_vector(&strs));
        }
        CanvasEvent::LayerTransformPreview {
            id,
            center,
            size,
            rotation_deg,
            rotation_euler,
        } => {
            args.kind = evt_wire::EventKind::LayerTransformPreview;
            args.layer_id = Some(fbb.create_string(id));
            center_s = vec3(*center);
            size_s = vec3(*size);
            args.center = Some(&center_s);
            args.size = Some(&size_s);
            if let Some(rot) = rotation_deg {
                args.rotation_deg = *rot;
                args.has_rotation = true;
            }
            if let Some(euler) = rotation_euler {
                rot_euler_s = vec3(*euler);
                args.rotation_euler = Some(&rot_euler_s);
            }
        }
        CanvasEvent::LayerTransformCommitted {
            id,
            center,
            size,
            rotation_deg,
            rotation_euler,
            label,
        } => {
            args.kind = evt_wire::EventKind::LayerTransformCommitted;
            args.layer_id = Some(fbb.create_string(id));
            center_s = vec3(*center);
            size_s = vec3(*size);
            args.center = Some(&center_s);
            args.size = Some(&size_s);
            if let Some(rot) = rotation_deg {
                args.rotation_deg = *rot;
                args.has_rotation = true;
            }
            if let Some(euler) = rotation_euler {
                rot_euler_s = vec3(*euler);
                args.rotation_euler = Some(&rot_euler_s);
            }
            args.label = Some(fbb.create_string(label));
        }
        CanvasEvent::MultiMoveCommitted { moves, label } => {
            args.kind = evt_wire::EventKind::MultiMoveCommitted;
            let items: Vec<_> = moves
                .iter()
                .map(|m| {
                    let id = fbb.create_string(&m.id);
                    let center = vec3(m.center);
                    evt_wire::LayerMoveItem::create(
                        &mut fbb,
                        &evt_wire::LayerMoveItemArgs {
                            id: Some(id),
                            center: Some(&center),
                        },
                    )
                })
                .collect();
            args.moves = Some(fbb.create_vector(&items));
            args.label = Some(fbb.create_string(label));
        }
        CanvasEvent::CameraChanged {
            position,
            target,
            commit,
        } => {
            args.kind = evt_wire::EventKind::CameraChanged;
            cam_pos_s = vec3(*position);
            cam_target_s = vec3(*target);
            args.camera_position = Some(&cam_pos_s);
            args.camera_target = Some(&cam_target_s);
            args.commit = *commit;
        }
        CanvasEvent::ViewportChanged {
            origin_x,
            origin_y,
            scale_x,
            scale_y,
            fit_percent,
            zoom_percent,
            zoom_is_fit,
        } => {
            args.kind = evt_wire::EventKind::ViewportChanged;
            args.origin_x = *origin_x;
            args.origin_y = *origin_y;
            args.scale_x = *scale_x;
            args.scale_y = *scale_y;
            args.fit_percent = *fit_percent;
            args.zoom_percent = *zoom_percent;
            args.zoom_is_fit = *zoom_is_fit;
        }
        CanvasEvent::ContextMenu {
            client_x,
            client_y,
            layer_id,
        } => {
            args.kind = evt_wire::EventKind::ContextMenu;
            args.client_x = *client_x;
            args.client_y = *client_y;
            args.layer_id = layer_id.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::Telemetry {
            fps,
            visible_layers,
            total_layers,
        } => {
            args.kind = evt_wire::EventKind::Telemetry;
            args.fps = *fps;
            args.visible_layers = *visible_layers as u32;
            args.total_layers = *total_layers as u32;
        }
        CanvasEvent::WidgetInteraction {
            layer_id,
            kind,
            value,
        } => {
            args.kind = evt_wire::EventKind::WidgetInteraction;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.interaction_kind = Some(fbb.create_string(kind));
            args.interaction_value = Some(fbb.create_string(value));
        }
        CanvasEvent::ChartElementClicked {
            layer_id,
            series_index,
            data_index,
            category,
            value,
        } => {
            args.kind = evt_wire::EventKind::ChartElementClicked;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.series_index = *series_index;
            args.data_index = *data_index;
            args.category = Some(fbb.create_string(category));
            if let Some(val) = value {
                args.numeric_value = *val;
                args.has_numeric_value = true;
            }
        }
        CanvasEvent::LayerSelected {
            layer_id,
            node_id,
            ids,
        } => {
            args.kind = evt_wire::EventKind::LayerSelected;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = node_id.as_deref().map(|s| fbb.create_string(s));
            let strs: Vec<_> = ids.iter().map(|s| fbb.create_string(s)).collect();
            args.ids = Some(fbb.create_vector(&strs));
        }
        CanvasEvent::ObjectClicked {
            layer_id,
            node_id,
            hit_point,
            button,
            monomer_id,
        } => {
            args.kind = evt_wire::EventKind::ObjectClicked;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            if let Some(pt) = hit_point {
                hit_point_s = vec3(*pt);
                args.hit_point = Some(&hit_point_s);
            }
            if let Some(btn) = button {
                args.button = *btn;
                args.has_button = true;
            }
            args.monomer_id = monomer_id.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::ObjectHoverEnter {
            layer_id,
            node_id,
            monomer_id,
        } => {
            args.kind = evt_wire::EventKind::ObjectHoverEnter;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.monomer_id = monomer_id.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::ObjectHoverLeave {
            layer_id,
            node_id,
            monomer_id,
        } => {
            args.kind = evt_wire::EventKind::ObjectHoverLeave;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.monomer_id = monomer_id.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::MarkerClicked {
            layer_id,
            node_id,
            marker_id,
            marker_key,
            marker_state,
        } => {
            args.kind = evt_wire::EventKind::MarkerClicked;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.marker_id = Some(fbb.create_string(marker_id));
            args.marker_key = marker_key.as_deref().map(|s| fbb.create_string(s));
            args.marker_state = marker_state.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::MarkerSelected {
            layer_id,
            node_id,
            marker_id,
            marker_key,
            marker_state,
        } => {
            args.kind = evt_wire::EventKind::MarkerSelected;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.marker_id = Some(fbb.create_string(marker_id));
            args.marker_key = marker_key.as_deref().map(|s| fbb.create_string(s));
            args.marker_state = marker_state.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::MarkerDeselected {
            layer_id,
            node_id,
            marker_id,
            marker_key,
        } => {
            args.kind = evt_wire::EventKind::MarkerDeselected;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.marker_id = Some(fbb.create_string(marker_id));
            args.marker_key = marker_key.as_deref().map(|s| fbb.create_string(s));
        }
        CanvasEvent::DistanceNear {
            layer_id,
            node_id,
            distance_m,
        } => {
            args.kind = evt_wire::EventKind::DistanceNear;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.distance_m = *distance_m;
        }
        CanvasEvent::DistanceFar {
            layer_id,
            node_id,
            distance_m,
        } => {
            args.kind = evt_wire::EventKind::DistanceFar;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.distance_m = *distance_m;
        }
        CanvasEvent::FrustumEnter { layer_id, node_id } => {
            args.kind = evt_wire::EventKind::FrustumEnter;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
        }
        CanvasEvent::FrustumExit { layer_id, node_id } => {
            args.kind = evt_wire::EventKind::FrustumExit;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
        }
        CanvasEvent::TelemetryUpdated {
            fps,
            visible_layers,
            total_layers,
            draw_calls,
            vertices,
            max_texture_px,
            gpu_tier,
            light3d_active,
            origin_distance_m,
            mercator_clamped,
            memory_mb,
            warnings,
            warning_codes,
            prepass_active,
            high_cost_fx_count,
        } => {
            args.kind = evt_wire::EventKind::TelemetryUpdated;
            args.fps = *fps;
            args.visible_layers = *visible_layers as u32;
            args.total_layers = *total_layers as u32;
            args.draw_calls = *draw_calls;
            args.vertices = *vertices;
            args.max_texture_px = *max_texture_px;
            args.gpu_tier = Some(fbb.create_string(gpu_tier));
            args.light3d_active = *light3d_active;
            args.origin_distance_m = *origin_distance_m;
            args.mercator_clamped = *mercator_clamped;
            args.memory_mb = *memory_mb;
            let warn_offsets: Vec<_> = warnings.iter().map(|w| fbb.create_string(w)).collect();
            args.warnings = Some(fbb.create_vector(&warn_offsets));
            let code_offsets: Vec<_> = warning_codes
                .iter()
                .copied()
                .map(encode_warning_code)
                .collect();
            args.warning_codes = Some(fbb.create_vector(&code_offsets));
            args.prepass_active = *prepass_active;
            args.high_cost_fx_count = *high_cost_fx_count;
        }
        CanvasEvent::PresetViewReached {
            camera_id,
            preset_id,
        } => {
            args.kind = evt_wire::EventKind::PresetViewReached;
            args.camera_id = Some(fbb.create_string(camera_id));
            args.preset_id = Some(fbb.create_string(preset_id));
        }
        CanvasEvent::WalkPatrolFinished { camera_id } => {
            args.kind = evt_wire::EventKind::WalkPatrolFinished;
            args.camera_id = Some(fbb.create_string(camera_id));
        }
        CanvasEvent::PointerLockChanged { camera_id, locked } => {
            args.kind = evt_wire::EventKind::PointerLockChanged;
            args.camera_id = Some(fbb.create_string(camera_id));
            args.pointer_locked = *locked;
        }
        CanvasEvent::PlottingDiagnostic {
            layer_id,
            node_id,
            code,
            message,
        } => {
            args.kind = evt_wire::EventKind::PlottingDiagnostic;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.diagnostic_code = encode_plotting_diag_kind(*code);
            args.diagnostic_message = Some(fbb.create_string(message));
        }
        CanvasEvent::FxDiagnostic {
            layer_id,
            node_id,
            code,
            message,
        } => {
            args.kind = evt_wire::EventKind::FxDiagnostic;
            args.layer_id = Some(fbb.create_string(layer_id));
            args.node_id = Some(fbb.create_string(node_id));
            args.fx_diagnostic_code = encode_fx_diag_code(*code);
            args.diagnostic_message = Some(fbb.create_string(message));
        }
        CanvasEvent::CameraFocusNearVertical {
            camera_id,
            distance_m,
            prev_distance_m,
        } => {
            args.kind = evt_wire::EventKind::CameraFocusNearVertical;
            args.camera_id = Some(fbb.create_string(camera_id));
            args.distance_m = *distance_m;
            if let Some(prev) = *prev_distance_m {
                args.has_prev_distance = true;
                args.prev_distance_m = prev;
            }
        }
        CanvasEvent::CameraFocusFarVertical {
            camera_id,
            distance_m,
            prev_distance_m,
        } => {
            args.kind = evt_wire::EventKind::CameraFocusFarVertical;
            args.camera_id = Some(fbb.create_string(camera_id));
            args.distance_m = *distance_m;
            if let Some(prev) = *prev_distance_m {
                args.has_prev_distance = true;
                args.prev_distance_m = prev;
            }
        }
        CanvasEvent::AssetLoadProgress {
            loading,
            loaded,
            failed,
            revision,
        } => {
            args.kind = evt_wire::EventKind::AssetLoadProgress;
            args.assets_loading = *loading;
            args.assets_loaded = *loaded;
            args.assets_failed = *failed;
            args.assets_revision = *revision;
        }
    }

    let root = evt_wire::CanvasEventSnapshot::create(&mut fbb, &args);
    evt_wire::finish_canvas_event_snapshot_buffer(&mut fbb, root);
    fbb.finished_data().to_vec()
}

/// Decodes and verifies a `DTEV` FlatBuffers event payload into a [`CanvasEvent`].
///
/// # Errors
/// Returns [`ProtocolError`] if the `DTEV` identifier is missing, FlatBuffers verification fails,
/// or the event kind is unrecognized.
pub fn decode_canvas_event(bytes: &[u8]) -> Result<CanvasEvent, ProtocolError> {
    const HEADER_LEN: usize = flatbuffers::SIZE_UOFFSET + flatbuffers::FILE_IDENTIFIER_LENGTH;
    if !(HEADER_LEN..=MAX_BUFFER_BYTES).contains(&bytes.len())
        || !evt_wire::canvas_event_snapshot_buffer_has_identifier(bytes)
    {
        return Err(ProtocolError::WrongIdentifier { expected: "DTEV" });
    }
    let opts = VerifierOptions {
        max_depth: 16,
        max_tables: 4096,
        max_apparent_size: MAX_BUFFER_BYTES,
        ..VerifierOptions::default()
    };
    let snap = evt_wire::root_as_canvas_event_snapshot_with_opts(&opts, bytes)?;
    let vec3 =
        |v: Option<&evt_wire::EventVec3>| v.map_or([0.0, 0.0, 0.0], |p| [p.x(), p.y(), p.z()]);

    match snap.kind() {
        evt_wire::EventKind::SelectionChanged => Ok(CanvasEvent::SelectionChanged {
            ids: snap
                .ids()
                .map(|ids| ids.iter().map(str::to_owned).collect())
                .unwrap_or_default(),
        }),
        evt_wire::EventKind::LayerTransformPreview => Ok(CanvasEvent::LayerTransformPreview {
            id: snap.layer_id().unwrap_or_default().to_owned(),
            center: vec3(snap.center()),
            size: vec3(snap.size()),
            rotation_deg: snap.has_rotation().then(|| snap.rotation_deg()),
            rotation_euler: snap.rotation_euler().map(|r| [r.x(), r.y(), r.z()]),
        }),
        evt_wire::EventKind::LayerTransformCommitted => Ok(CanvasEvent::LayerTransformCommitted {
            id: snap.layer_id().unwrap_or_default().to_owned(),
            center: vec3(snap.center()),
            size: vec3(snap.size()),
            rotation_deg: snap.has_rotation().then(|| snap.rotation_deg()),
            rotation_euler: snap.rotation_euler().map(|r| [r.x(), r.y(), r.z()]),
            label: snap.label().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::MultiMoveCommitted => Ok(CanvasEvent::MultiMoveCommitted {
            moves: snap
                .moves()
                .map(|items| {
                    items
                        .iter()
                        .map(|item| LayerMove {
                            id: item.id().to_owned(),
                            center: vec3(item.center()),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            label: snap.label().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::CameraChanged => Ok(CanvasEvent::CameraChanged {
            position: vec3(snap.camera_position()),
            target: vec3(snap.camera_target()),
            commit: snap.commit(),
        }),
        evt_wire::EventKind::ViewportChanged => Ok(CanvasEvent::ViewportChanged {
            origin_x: snap.origin_x(),
            origin_y: snap.origin_y(),
            scale_x: snap.scale_x(),
            scale_y: snap.scale_y(),
            fit_percent: snap.fit_percent(),
            zoom_percent: snap.zoom_percent(),
            zoom_is_fit: snap.zoom_is_fit(),
        }),
        evt_wire::EventKind::ContextMenu => Ok(CanvasEvent::ContextMenu {
            client_x: snap.client_x(),
            client_y: snap.client_y(),
            layer_id: snap.layer_id().map(str::to_owned),
        }),
        evt_wire::EventKind::Telemetry => Ok(CanvasEvent::Telemetry {
            fps: snap.fps(),
            visible_layers: snap.visible_layers() as usize,
            total_layers: snap.total_layers() as usize,
        }),
        evt_wire::EventKind::WidgetInteraction => Ok(CanvasEvent::WidgetInteraction {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            kind: snap.interaction_kind().unwrap_or_default().to_owned(),
            value: snap.interaction_value().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::ChartElementClicked => Ok(CanvasEvent::ChartElementClicked {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            series_index: snap.series_index(),
            data_index: snap.data_index(),
            category: snap.category().unwrap_or_default().to_owned(),
            value: snap.has_numeric_value().then(|| snap.numeric_value()),
        }),
        evt_wire::EventKind::LayerSelected => Ok(CanvasEvent::LayerSelected {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: opt_non_empty(snap.node_id()),
            ids: snap
                .ids()
                .map(|ids| ids.iter().map(str::to_owned).collect())
                .unwrap_or_default(),
        }),
        evt_wire::EventKind::ObjectClicked => Ok(CanvasEvent::ObjectClicked {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            hit_point: snap
                .hit_point()
                .or_else(|| snap.center())
                .map(|p| [p.x(), p.y(), p.z()]),
            button: snap.has_button().then(|| snap.button()),
            monomer_id: opt_non_empty(snap.monomer_id()),
        }),
        evt_wire::EventKind::ObjectHoverEnter => Ok(CanvasEvent::ObjectHoverEnter {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            monomer_id: opt_non_empty(snap.monomer_id()),
        }),
        evt_wire::EventKind::ObjectHoverLeave => Ok(CanvasEvent::ObjectHoverLeave {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            monomer_id: opt_non_empty(snap.monomer_id()),
        }),
        evt_wire::EventKind::MarkerClicked => Ok(CanvasEvent::MarkerClicked {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            marker_id: snap.marker_id().unwrap_or_default().to_owned(),
            marker_key: opt_non_empty(snap.marker_key()),
            marker_state: opt_non_empty(snap.marker_state()),
        }),
        evt_wire::EventKind::MarkerSelected => Ok(CanvasEvent::MarkerSelected {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            marker_id: snap.marker_id().unwrap_or_default().to_owned(),
            marker_key: opt_non_empty(snap.marker_key()),
            marker_state: opt_non_empty(snap.marker_state()),
        }),
        evt_wire::EventKind::MarkerDeselected => Ok(CanvasEvent::MarkerDeselected {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            marker_id: snap.marker_id().unwrap_or_default().to_owned(),
            marker_key: opt_non_empty(snap.marker_key()),
        }),
        evt_wire::EventKind::DistanceNear => Ok(CanvasEvent::DistanceNear {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            distance_m: snap.distance_m(),
        }),
        evt_wire::EventKind::DistanceFar => Ok(CanvasEvent::DistanceFar {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            distance_m: snap.distance_m(),
        }),
        evt_wire::EventKind::FrustumEnter => Ok(CanvasEvent::FrustumEnter {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::FrustumExit => Ok(CanvasEvent::FrustumExit {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::TelemetryUpdated => Ok(CanvasEvent::TelemetryUpdated {
            fps: snap.fps(),
            visible_layers: snap.visible_layers() as usize,
            total_layers: snap.total_layers() as usize,
            draw_calls: snap.draw_calls(),
            vertices: snap.vertices(),
            max_texture_px: snap.max_texture_px(),
            gpu_tier: snap.gpu_tier().unwrap_or_default().to_owned(),
            light3d_active: snap.light3d_active(),
            origin_distance_m: snap.origin_distance_m(),
            mercator_clamped: snap.mercator_clamped(),
            memory_mb: snap.memory_mb(),
            warnings: snap
                .warnings()
                .map(|ws| ws.iter().map(str::to_owned).collect())
                .unwrap_or_default(),
            warning_codes: snap
                .warning_codes()
                .map(|codes| codes.iter().map(decode_warning_code).collect())
                .unwrap_or_default(),
            prepass_active: snap.prepass_active(),
            high_cost_fx_count: snap.high_cost_fx_count(),
        }),
        evt_wire::EventKind::PresetViewReached => Ok(CanvasEvent::PresetViewReached {
            camera_id: snap.camera_id().unwrap_or_default().to_owned(),
            preset_id: snap.preset_id().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::WalkPatrolFinished => Ok(CanvasEvent::WalkPatrolFinished {
            camera_id: snap.camera_id().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::PointerLockChanged => Ok(CanvasEvent::PointerLockChanged {
            camera_id: snap.camera_id().unwrap_or_default().to_owned(),
            locked: snap.pointer_locked(),
        }),
        evt_wire::EventKind::PlottingDiagnostic => Ok(CanvasEvent::PlottingDiagnostic {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            code: decode_plotting_diag_kind(snap.diagnostic_code()),
            message: snap.diagnostic_message().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::FxDiagnostic => Ok(CanvasEvent::FxDiagnostic {
            layer_id: snap.layer_id().unwrap_or_default().to_owned(),
            node_id: snap.node_id().unwrap_or_default().to_owned(),
            code: decode_fx_diag_code(snap.fx_diagnostic_code()),
            message: snap.diagnostic_message().unwrap_or_default().to_owned(),
        }),
        evt_wire::EventKind::CameraFocusNearVertical => Ok(CanvasEvent::CameraFocusNearVertical {
            camera_id: snap.camera_id().unwrap_or_default().to_owned(),
            distance_m: snap.distance_m(),
            prev_distance_m: snap.has_prev_distance().then(|| snap.prev_distance_m()),
        }),
        evt_wire::EventKind::CameraFocusFarVertical => Ok(CanvasEvent::CameraFocusFarVertical {
            camera_id: snap.camera_id().unwrap_or_default().to_owned(),
            distance_m: snap.distance_m(),
            prev_distance_m: snap.has_prev_distance().then(|| snap.prev_distance_m()),
        }),
        evt_wire::EventKind::AssetLoadProgress => Ok(CanvasEvent::AssetLoadProgress {
            loading: snap.assets_loading(),
            loaded: snap.assets_loaded(),
            failed: snap.assets_failed(),
            revision: snap.assets_revision(),
        }),
        other => Err(ProtocolError::Validation(format!(
            "unrecognized DTEV event kind {}",
            other.0
        ))),
    }
}
