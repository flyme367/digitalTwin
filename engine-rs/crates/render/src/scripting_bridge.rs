//! Bridges decoupled Lua 5.4 [`ScriptCommand`] batches onto [`TwinSurfaceState`] using the
//! existing O(K) zero-rebuild `patch_3d_nodes` fast path and scene controls.

use bevy::platform::collections::HashSet;

use digitaltwin_scene::{SceneView, TwinSceneDocument};
use digitaltwin_scripting::{
    AlarmSeverity, LuaScriptSource, NodePatchCommand, NodeSnapshotEntry, ScriptCommand,
    ScriptErrorKind, ScriptLogLevel,
};

use crate::surface::{
    NODE_PATCH_OPACITY, NODE_PATCH_POSITION, NODE_PATCH_ROTATION_DEG, NODE_PATCH_SCALE,
    NODE_PATCH_VISIBLE, NodeLivePatch, TwinSurfaceState,
};

/// Alarm record surfaced from a Lua 5.4 script batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptAlarmRecord {
    pub script_id: String,
    pub node_id: Option<String>,
    pub severity: AlarmSeverity,
    pub code: String,
    pub message: String,
}

/// Custom event emitted from a Lua 5.4 script batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptEmittedEvent {
    pub script_id: String,
    pub target_node_id: Option<String>,
    pub event_name: String,
    pub payload_json: String,
}

/// Log record emitted from a Lua 5.4 script batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptLogRecord {
    pub script_id: String,
    pub level: ScriptLogLevel,
    pub message: String,
}

/// Fault record reported by the Lua 5.4 sandbox or worker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptFaultRecord {
    pub script_id: String,
    pub kind: ScriptErrorKind,
    pub message: String,
}

/// Summary produced by [`apply_script_commands_to_surface`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScriptSurfaceApplyOutcome {
    /// Total 3D nodes patched via the O(K) live-patch fast path.
    pub patched_node_count: u32,
    /// Total scene-mutating commands applied (`PatchNodes`, `SwitchNodeState`, `SelectNodes`,
    /// `SetCameraPose`, `FlyToPreset`).
    pub applied_command_count: u32,
    /// Digital twin IoT alarms raised by Lua scripts.
    pub alarms: Vec<ScriptAlarmRecord>,
    /// Custom events emitted for UI or cross-component linkage.
    pub emitted_events: Vec<ScriptEmittedEvent>,
    /// Structured logs emitted by `twin.log` / `print`.
    pub logs: Vec<ScriptLogRecord>,
    /// Script syntax/runtime/fuel/timeout/memory/worker faults.
    pub faults: Vec<ScriptFaultRecord>,
}

fn resolve_twin_doc_for_slot<'a>(
    state: &'a TwinSurfaceState,
    slot_id: &str,
) -> Option<&'a TwinSceneDocument> {
    let trimmed = slot_id.trim();
    if trimmed.is_empty() {
        return state.active_twin_settings();
    }
    state
        .doc
        .active_board
        .layers
        .iter()
        .find(|layer| layer.id == trimmed)
        .and_then(|layer| layer.twin_scene.as_deref())
        .and_then(|board| board.twin_scene_doc.as_ref())
        .or_else(|| {
            state.doc.foreboard.as_ref().and_then(|fore| {
                fore.layers
                    .iter()
                    .find(|layer| layer.id == trimmed)
                    .and_then(|layer| layer.twin_scene.as_deref())
                    .and_then(|board| board.twin_scene_doc.as_ref())
            })
        })
        .or_else(|| {
            state.doc.backboard.as_ref().and_then(|back| {
                back.layers
                    .iter()
                    .find(|layer| layer.id == trimmed)
                    .and_then(|layer| layer.twin_scene.as_deref())
                    .and_then(|board| board.twin_scene_doc.as_ref())
            })
        })
        .or_else(|| state.active_twin_settings())
}

fn collect_board_twin_docs<'a>(
    state: &'a TwinSurfaceState,
    slot_id: &str,
) -> Vec<&'a TwinSceneDocument> {
    if !slot_id.trim().is_empty() {
        return resolve_twin_doc_for_slot(state, slot_id)
            .into_iter()
            .collect();
    }
    let mut docs: Vec<&'a TwinSceneDocument> = Vec::with_capacity(4);
    let mut push_doc = |doc: &'a TwinSceneDocument| {
        if !docs.iter().any(|existing| std::ptr::eq(*existing, doc)) {
            docs.push(doc);
        }
    };
    for board in [
        Some(&state.doc.active_board),
        state.doc.foreboard.as_ref(),
        state.doc.backboard.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        if let Some(doc) = board.twin_scene_doc.as_ref() {
            push_doc(doc);
        }
        for layer in &board.layers {
            if let Some(doc) = layer
                .twin_scene
                .as_deref()
                .and_then(|sub| sub.twin_scene_doc.as_ref())
            {
                push_doc(doc);
            }
        }
    }
    if let Some(doc) = state.active_twin_settings() {
        push_doc(doc);
    }
    docs
}

fn is_internal_meta_node(node_id: &str) -> bool {
    node_id.is_empty()
        || node_id == "__scene_meta__"
        || node_id == "__sky_meta__"
        || node_id.starts_with("__cam_meta_")
}

/// Extracts a flat immutable [`NodeSnapshotEntry`] batch for all user 3D nodes in `slot_id`
/// (including foreboard/backboard scenes when `slot_id` is empty).
#[must_use]
pub fn extract_node_snapshots_for_slot(
    state: &TwinSurfaceState,
    slot_id: &str,
) -> Vec<NodeSnapshotEntry> {
    let docs = collect_board_twin_docs(state, slot_id);
    let total_nodes: usize = docs.iter().map(|doc| doc.nodes.len()).sum();
    let mut out = Vec::with_capacity(total_nodes);
    let mut seen_ids = HashSet::with_capacity(total_nodes);
    for doc in docs {
        for node in &doc.nodes {
            if is_internal_meta_node(&node.id) || !seen_ids.insert(node.id.as_str()) {
                continue;
            }
            out.push(NodeSnapshotEntry {
                node_id: node.id.clone(),
                position: node.position,
                rotation_deg: node.rotation_deg,
                scale: node.scale,
                visible: node.visible,
                opacity: node.opacity,
            });
        }
    }
    out
}

/// Extracts all Lua 5.4 extension scripts declared on `slot_id` (and foreboard/backboard
/// documents when `slot_id` is empty), deduplicated by script ID.
#[must_use]
pub fn extract_lua_scripts_from_state(
    state: &TwinSurfaceState,
    slot_id: &str,
) -> Vec<LuaScriptSource> {
    let docs = collect_board_twin_docs(state, slot_id);
    let total_exts: usize = docs.iter().map(|doc| doc.extensions.len()).sum();
    let mut out = Vec::with_capacity(total_exts);
    let mut seen_ids = HashSet::with_capacity(total_exts);
    for doc in docs {
        for ext in &doc.extensions {
            if !seen_ids.insert(ext.id.as_str()) {
                continue;
            }
            out.push(LuaScriptSource::from_twin_extension(ext));
        }
    }
    out
}

fn to_live_patch(patch: &NodePatchCommand) -> NodeLivePatch {
    let mask = NODE_PATCH_POSITION
        | NODE_PATCH_ROTATION_DEG
        | NODE_PATCH_SCALE
        | NODE_PATCH_VISIBLE
        | NODE_PATCH_OPACITY;
    NodeLivePatch {
        node_id: patch.node_id.clone(),
        flags: patch.flags & mask,
        position: patch.position,
        rotation_deg: patch.rotation_deg,
        scale: patch.scale,
        visible: patch.visible,
        opacity: patch.opacity,
    }
}

/// Applies a drained batch of asynchronous [`ScriptCommand`] items onto `state` without ever
/// invoking Lua on the Bevy render thread.
pub fn apply_script_commands_to_surface(
    state: &mut TwinSurfaceState,
    commands: &[ScriptCommand],
) -> ScriptSurfaceApplyOutcome {
    let mut outcome = ScriptSurfaceApplyOutcome::default();

    for cmd in commands {
        match cmd {
            ScriptCommand::PatchNodes { slot_id, patches } => {
                if patches.is_empty() {
                    continue;
                }
                let live_patches: Vec<NodeLivePatch> = patches.iter().map(to_live_patch).collect();
                if let Ok(updated) = state.patch_3d_nodes(slot_id, &live_patches) {
                    outcome.patched_node_count = outcome.patched_node_count.saturating_add(updated);
                    if updated > 0 {
                        outcome.applied_command_count =
                            outcome.applied_command_count.saturating_add(1);
                    }
                }
            }
            ScriptCommand::SwitchNodeState {
                slot_id,
                node_id,
                state_name,
            } => {
                if state
                    .switch_node_state(slot_id, node_id, state_name)
                    .is_ok()
                {
                    outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
                }
            }
            ScriptCommand::SelectNodes { slot_id, node_ids } => {
                let resolved_slot = if !slot_id.trim().is_empty()
                    || state.doc.active_board.view == SceneView::Scene
                {
                    slot_id.clone()
                } else {
                    state
                        .embedded
                        .active_layer_id
                        .clone()
                        .or_else(|| {
                            state
                                .doc
                                .active_board
                                .layers
                                .iter()
                                .find(|layer| !layer.hidden && layer.twin_scene.is_some())
                                .map(|layer| layer.id.clone())
                        })
                        .unwrap_or_default()
                };
                state.set_selected_3d_nodes(&resolved_slot, node_ids);
                outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
            }
            ScriptCommand::SetCameraPose { position, target } => {
                state.set_cesium_camera_pose(*position, *target);
                outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
            }
            ScriptCommand::FlyToPreset {
                camera_id,
                preset_id,
                duration_sec,
            } => {
                if state
                    .fly_to_camera_preset(camera_id, preset_id, Some(*duration_sec))
                    .is_ok()
                {
                    outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
                }
            }
            ScriptCommand::RaiseAlarm {
                script_id,
                node_id,
                severity,
                code,
                message,
            } => {
                outcome.alarms.push(ScriptAlarmRecord {
                    script_id: script_id.clone(),
                    node_id: node_id.clone(),
                    severity: *severity,
                    code: code.clone(),
                    message: message.clone(),
                });
            }
            ScriptCommand::EmitEvent {
                script_id,
                target_node_id,
                event_name,
                payload_json,
            } => {
                outcome.emitted_events.push(ScriptEmittedEvent {
                    script_id: script_id.clone(),
                    target_node_id: target_node_id.clone(),
                    event_name: event_name.clone(),
                    payload_json: payload_json.clone(),
                });
            }
            ScriptCommand::Log {
                script_id,
                level,
                message,
            } => {
                outcome.logs.push(ScriptLogRecord {
                    script_id: script_id.clone(),
                    level: *level,
                    message: message.clone(),
                });
            }
            ScriptCommand::ScriptError {
                script_id,
                kind,
                message,
            } => {
                outcome.faults.push(ScriptFaultRecord {
                    script_id: script_id.clone(),
                    kind: *kind,
                    message: message.clone(),
                });
            }
            ScriptCommand::BatchComplete { .. } => {}
            ScriptCommand::SetNodeHighlight {
                slot_id,
                node_id,
                color,
                intensity,
                pulse_hz,
            } => {
                if state
                    .set_node_highlight_emissive(
                        slot_id,
                        node_id,
                        color.as_deref(),
                        *intensity,
                        *pulse_hz,
                    )
                    .is_ok()
                {
                    outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
                }
            }
            ScriptCommand::ControlAnimation {
                slot_id,
                node_id,
                action,
                clip_name,
                speed,
                loop_anim,
                frame,
            } => {
                if state
                    .control_node_animation(
                        slot_id,
                        node_id,
                        *action,
                        clip_name.as_deref(),
                        *speed,
                        *loop_anim,
                        *frame,
                    )
                    .is_ok()
                {
                    outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
                }
            }
            ScriptCommand::SetNodeBadgeText {
                slot_id,
                node_id,
                item_key,
                text,
                text_color,
                font_size,
            } => {
                if state
                    .set_node_badge_text(
                        slot_id,
                        node_id,
                        item_key.as_deref(),
                        text,
                        text_color.as_deref(),
                        *font_size,
                    )
                    .is_ok()
                {
                    outcome.applied_command_count = outcome.applied_command_count.saturating_add(1);
                }
            }
        }
    }

    outcome
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode,
        SceneView, TwinAutoSelectMode, TwinExtensionScript, TwinMarkerItem, TwinMarkerState,
        TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode, ZoomMode,
    };
    use digitaltwin_scripting::{
        AlarmSeverity, AnimationControlAction, NodePatchCommand, PATCH_POSITION, PATCH_VISIBLE,
        ScriptCommand,
    };

    use super::{
        apply_script_commands_to_surface, extract_lua_scripts_from_state,
        extract_node_snapshots_for_slot,
    };
    use crate::surface::TwinSurfaceState;

    #[test]
    fn extracts_snapshots_and_applies_lua_patch_commands_via_live_patch_fast_path() {
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".to_owned(),
                name: "3D".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![
                        TwinSceneNode {
                            id: "__scene_meta__".to_owned(),
                            name: "meta".to_owned(),
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "pump_01".to_owned(),
                            name: "主循环泵".to_owned(),
                            kind: TwinNodeKind::Primitive,
                            position: [1.0, 2.0, 3.0],
                            visible: true,
                            ..TwinSceneNode::default()
                        },
                    ],
                    extensions: vec![
                        TwinExtensionScript {
                            id: "lua_1".to_owned(),
                            target_node_id: Some("pump_01".to_owned()),
                            name: "泵联动".to_owned(),
                            enabled: true,
                            code: "-- @lang: lua54\nfunction on_tick(s) end".to_owned(),
                        },
                        TwinExtensionScript {
                            id: "lua_2".to_owned(),
                            target_node_id: None,
                            name: "禁用脚本".to_owned(),
                            enabled: false,
                            code: "function on_init() end".to_owned(),
                        },
                    ],
                    ..TwinSceneDocument::default()
                }),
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

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let snapshots = extract_node_snapshots_for_slot(&state, "");
        assert_eq!(snapshots.len(), 1);
        assert_eq!(snapshots[0].node_id, "pump_01");
        assert_eq!(snapshots[0].position, [1.0, 2.0, 3.0]);

        let lua_scripts = extract_lua_scripts_from_state(&state, "");
        assert_eq!(lua_scripts.len(), 2);
        assert_eq!(lua_scripts[0].id, "lua_1");
        assert!(lua_scripts[0].enabled);
        assert_eq!(lua_scripts[1].id, "lua_2");
        assert!(!lua_scripts[1].enabled);

        let rev_before = state.scene_revision;
        let outcome = apply_script_commands_to_surface(
            &mut state,
            &[
                ScriptCommand::PatchNodes {
                    slot_id: String::new(),
                    patches: vec![NodePatchCommand {
                        node_id: "pump_01".to_owned(),
                        flags: PATCH_POSITION | PATCH_VISIBLE,
                        position: [9.0, 4.0, -2.0],
                        rotation_deg: [0.0, 0.0, 0.0],
                        scale: [1.0, 1.0, 1.0],
                        visible: false,
                        opacity: 1.0,
                    }],
                },
                ScriptCommand::RaiseAlarm {
                    script_id: "lua_1".to_owned(),
                    node_id: Some("pump_01".to_owned()),
                    severity: AlarmSeverity::Critical,
                    code: "OVERHEAT".to_owned(),
                    message: "温度过高".to_owned(),
                },
            ],
        );

        // Zero-rebuild fast path: scene_revision stays untouched while node mutates in-place.
        assert_eq!(state.scene_revision, rev_before);
        assert_eq!(outcome.patched_node_count, 1);
        assert_eq!(outcome.applied_command_count, 1);
        assert_eq!(outcome.alarms.len(), 1);

        let updated = extract_node_snapshots_for_slot(&state, "");
        assert_eq!(updated[0].position, [9.0, 4.0, -2.0]);
        assert!(!updated[0].visible);
    }

    #[test]
    fn applies_extended_highlight_animation_and_badge_text_commands_and_restores_cleanly() {
        let mut anim_child = TwinSceneNode {
            id: "anim_child_1".to_owned(),
            name: "Spin".to_owned(),
            parent_id: Some("turbine_01".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        anim_child.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation".to_owned()),
        );

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".to_owned(),
                name: "3D".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![
                        TwinSceneNode {
                            id: "pump_01".to_owned(),
                            name: "主循环泵".to_owned(),
                            kind: TwinNodeKind::Primitive,
                            highlight_color: Some("#38bdf8".to_owned()),
                            highlight_on_pick: false,
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "turbine_01".to_owned(),
                            name: "风机".to_owned(),
                            kind: TwinNodeKind::GltfModel,
                            children: vec!["anim_child_1".to_owned()],
                            payload: Some(TwinNodePayload::GltfModel {
                                model_url: "turbine.glb".to_owned(),
                                animation_clips: vec!["Idle".to_owned(), "Spin".to_owned()],
                                active_clip: Some("Idle".to_owned()),
                                show_sub_elements: false,
                                clipping_enabled: false,
                                clipping_normal: [0.0, 1.0, 0.0],
                                clipping_distance: 0.0,
                            }),
                            ..TwinSceneNode::default()
                        },
                        anim_child,
                        TwinSceneNode {
                            id: "marker_01".to_owned(),
                            name: "温度标牌".to_owned(),
                            kind: TwinNodeKind::Marker,
                            payload: Some(TwinNodePayload::Marker {
                                marker_key: "marker_01".to_owned(),
                                simultaneous_select: false,
                                click_to_deselect: true,
                                hide_unselected_on_select: false,
                                position_tween: false,
                                auto_select: TwinAutoSelectMode::None,
                                carousel_interval_sec: 5.0,
                                disable_lighting: false,
                                self_lit: true,
                                lod_distance: 500.0,
                                states: vec![TwinMarkerState {
                                    state_id: "default".to_owned(),
                                    label: "初始标签".to_owned(),
                                    body_kind: 0,
                                    body_url: None,
                                    text_color: "#ffffff".to_owned(),
                                    text_size: 14.0,
                                }],
                                items: vec![TwinMarkerItem {
                                    key: "m1".to_owned(),
                                    name: "初始温度".to_owned(),
                                    position: [0.0, 2.0, 0.0],
                                    lon_lat_alt: [0.0, 0.0, 0.0],
                                    use_geo: false,
                                    state_id: "default".to_owned(),
                                    popup_panel_uid: None,
                                }],
                            }),
                            ..TwinSceneNode::default()
                        },
                    ],
                    ..TwinSceneDocument::default()
                }),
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

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        // 1. Apply alarm highlight/emissive + play animation + update 3D badge text
        let out1 = apply_script_commands_to_surface(
            &mut state,
            &[
                ScriptCommand::SetNodeHighlight {
                    slot_id: String::new(),
                    node_id: "pump_01".to_owned(),
                    color: Some("#ff2d2d".to_owned()),
                    intensity: 3.5,
                    pulse_hz: 2.0,
                },
                ScriptCommand::ControlAnimation {
                    slot_id: String::new(),
                    node_id: "turbine_01".to_owned(),
                    action: AnimationControlAction::Play,
                    clip_name: Some("Spin".to_owned()),
                    speed: Some(2.5),
                    loop_anim: Some(false),
                    frame: Some(12.0),
                },
                ScriptCommand::SetNodeBadgeText {
                    slot_id: String::new(),
                    node_id: "marker_01".to_owned(),
                    item_key: Some("m1".to_owned()),
                    text: "95.2°C 过温告警".to_owned(),
                    text_color: Some("#ff4d4f".to_owned()),
                    font_size: Some(18.0),
                },
            ],
        );
        assert_eq!(out1.applied_command_count, 3);

        let twin = state.active_twin_settings().expect("twin doc");
        let pump = twin.nodes.iter().find(|n| n.id == "pump_01").unwrap();
        assert_eq!(pump.highlight_color.as_deref(), Some("#ff2d2d"));
        assert!(pump.highlight_on_pick);
        assert_eq!(pump.material_id.as_deref(), Some("__lua_emissive:pump_01"));
        let dyn_mat = twin
            .materials
            .iter()
            .find(|m| m.id == "__lua_emissive:pump_01")
            .expect("dynamic emissive material");
        let pbr = dyn_mat.pbr.as_ref().expect("pbr cfg");
        assert_eq!(pbr.emissive_color, "#ff2d2d");
        assert!((pbr.emissive_intensity - 3.5).abs() < 1e-4);

        let turbine = twin.nodes.iter().find(|n| n.id == "turbine_01").unwrap();
        assert!(matches!(
            &turbine.payload,
            Some(TwinNodePayload::GltfModel { active_clip: Some(c), .. }) if c == "Spin"
        ));
        assert_eq!(
            turbine.extra_props.get("play-animation"),
            Some(&TwinPropValue::Bool(true))
        );
        assert_eq!(
            turbine.extra_props.get("animation-loop"),
            Some(&TwinPropValue::Bool(false))
        );
        let child_anim = twin.nodes.iter().find(|n| n.id == "anim_child_1").unwrap();
        assert_eq!(
            child_anim.extra_props.get("animation-name"),
            Some(&TwinPropValue::Str("Spin".to_owned()))
        );

        let marker = twin.nodes.iter().find(|n| n.id == "marker_01").unwrap();
        assert!(matches!(
            &marker.payload,
            Some(TwinNodePayload::Marker { items, states, .. })
                if items[0].name == "95.2°C 过温告警"
                    && states[0].text_color == "#ff4d4f"
                    && (states[0].text_size - 18.0).abs() < 1e-4
        ));

        // 2. Badge text update alone keeps scene_revision unchanged (zero 3D mesh rebuild)
        let rev_before_badge = state.scene_revision;
        let out_badge = apply_script_commands_to_surface(
            &mut state,
            &[ScriptCommand::SetNodeBadgeText {
                slot_id: String::new(),
                node_id: "pump_01".to_owned(),
                item_key: None,
                text: "主泵运行正常".to_owned(),
                text_color: Some("#22c55e".to_owned()),
                font_size: None,
            }],
        );
        assert_eq!(out_badge.applied_command_count, 1);
        assert_eq!(state.scene_revision, rev_before_badge);

        // 3. Clearing highlight restores original highlight_color/material_id & removes dynamic material,
        //    and pausing/stopping animation updates play-animation = false.
        let out2 = apply_script_commands_to_surface(
            &mut state,
            &[
                ScriptCommand::SetNodeHighlight {
                    slot_id: String::new(),
                    node_id: "pump_01".to_owned(),
                    color: None,
                    intensity: 0.0,
                    pulse_hz: 0.0,
                },
                ScriptCommand::ControlAnimation {
                    slot_id: String::new(),
                    node_id: "turbine_01".to_owned(),
                    action: AnimationControlAction::Stop,
                    clip_name: None,
                    speed: None,
                    loop_anim: None,
                    frame: Some(0.0),
                },
            ],
        );
        assert_eq!(out2.applied_command_count, 2);

        let twin2 = state.active_twin_settings().expect("twin doc");
        let pump2 = twin2.nodes.iter().find(|n| n.id == "pump_01").unwrap();
        assert_eq!(pump2.highlight_color.as_deref(), Some("#38bdf8"));
        assert!(!pump2.highlight_on_pick);
        assert_eq!(pump2.material_id, None);
        assert!(
            !twin2
                .materials
                .iter()
                .any(|m| m.id == "__lua_emissive:pump_01")
        );
        let turbine2 = twin2.nodes.iter().find(|n| n.id == "turbine_01").unwrap();
        assert_eq!(
            turbine2.extra_props.get("play-animation"),
            Some(&TwinPropValue::Bool(false))
        );
        assert_eq!(
            turbine2.extra_props.get("animation-go-frame"),
            Some(&TwinPropValue::Float(0.0))
        );
    }

    #[test]
    fn highlight_overrides_extra_props_flag_and_idempotent_extended_commands_preserve_scene_revision()
     {
        let mut pump = TwinSceneNode {
            id: "pump_01".to_owned(),
            name: "主循环泵".to_owned(),
            kind: TwinNodeKind::Primitive,
            highlight_color: Some("#38bdf8".to_owned()),
            highlight_on_pick: false,
            ..TwinSceneNode::default()
        };
        pump.extra_props
            .insert("highlight-on-pick".to_owned(), TwinPropValue::Bool(false));
        pump.extra_props.insert(
            "highlight-color".to_owned(),
            TwinPropValue::Str("#38bdf8".to_owned()),
        );

        let turbine = TwinSceneNode {
            id: "turbine_01".to_owned(),
            name: "风机".to_owned(),
            kind: TwinNodeKind::GltfModel,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "turbine.glb".to_owned(),
                animation_clips: vec!["Spin".to_owned()],
                active_clip: None,
                show_sub_elements: false,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
            }),
            ..TwinSceneNode::default()
        };

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".to_owned(),
                name: "3D".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![pump, turbine],
                    ..TwinSceneDocument::default()
                }),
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

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        // First call enables highlight and overrides `extra_props["highlight-on-pick"] = false`.
        let hl_cmd = ScriptCommand::SetNodeHighlight {
            slot_id: String::new(),
            node_id: "pump_01".to_owned(),
            color: Some("#ff2d2d".to_owned()),
            intensity: 3.0,
            pulse_hz: 1.5,
        };
        let anim_cmd = ScriptCommand::ControlAnimation {
            slot_id: String::new(),
            node_id: "turbine_01".to_owned(),
            action: AnimationControlAction::Play,
            clip_name: Some("Spin".to_owned()),
            speed: Some(2.0),
            loop_anim: Some(true),
            frame: None,
        };
        let badge_cmd = ScriptCommand::SetNodeBadgeText {
            slot_id: String::new(),
            node_id: "pump_01".to_owned(),
            item_key: None,
            text: "92°C".to_owned(),
            text_color: Some("#ff4d4f".to_owned()),
            font_size: Some(16.0),
        };
        let rev0 = state.scene_revision;
        apply_script_commands_to_surface(
            &mut state,
            &[hl_cmd.clone(), anim_cmd.clone(), badge_cmd.clone()],
        );
        assert!(state.scene_revision > rev0);
        let pump_after = state
            .active_twin_settings()
            .unwrap()
            .nodes
            .iter()
            .find(|n| n.id == "pump_01")
            .unwrap();
        assert_eq!(
            pump_after.extra_props.get("highlight-on-pick"),
            Some(&TwinPropValue::Bool(true))
        );

        // Idempotent repeated calls (typical 5-10Hz `on_tick`) MUST NOT bump `scene_revision` or `dirty_draw`.
        let rev_steady = state.scene_revision;
        state.dirty_draw = false;
        apply_script_commands_to_surface(&mut state, &[hl_cmd, anim_cmd, badge_cmd]);
        assert_eq!(state.scene_revision, rev_steady);
        assert!(!state.dirty_draw);

        // Clearing highlight restores original `extra_props["highlight-on-pick"] = false` and `highlight-color`.
        let clear_cmd = ScriptCommand::SetNodeHighlight {
            slot_id: String::new(),
            node_id: "pump_01".to_owned(),
            color: None,
            intensity: 0.0,
            pulse_hz: 0.0,
        };
        apply_script_commands_to_surface(&mut state, std::slice::from_ref(&clear_cmd));
        let pump_restored = state
            .active_twin_settings()
            .unwrap()
            .nodes
            .iter()
            .find(|n| n.id == "pump_01")
            .unwrap();
        assert_eq!(
            pump_restored.extra_props.get("highlight-on-pick"),
            Some(&TwinPropValue::Bool(false))
        );
        assert_eq!(
            pump_restored.extra_props.get("highlight-color"),
            Some(&TwinPropValue::Str("#38bdf8".to_owned()))
        );

        // Repeating clear_highlight on an already-cleared node is also a zero-revision no-op.
        let rev_after_clear = state.scene_revision;
        state.dirty_draw = false;
        apply_script_commands_to_surface(&mut state, &[clear_cmd]);
        assert_eq!(state.scene_revision, rev_after_clear);
        assert!(!state.dirty_draw);
    }

    #[test]
    fn extracts_foreboard_and_backboard_lua_scripts_and_nodes_with_dedup() {
        let make_ext = |id: &str, target: Option<&str>| TwinExtensionScript {
            id: id.to_owned(),
            target_node_id: target.map(str::to_owned),
            name: id.to_owned(),
            enabled: true,
            code: "function on_tick() end".to_owned(),
        };
        let make_node = |id: &str| TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            ..TwinSceneNode::default()
        };
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-main".to_owned(),
                name: "主看板".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![make_node("main_node"), make_node("shared_node")],
                    extensions: vec![
                        make_ext("ext_main", Some("__board__")),
                        make_ext("ext_dup", None),
                    ],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: Some(BoardLayerStack {
                id: "b-fore".to_owned(),
                name: "前景看板".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![make_node("fore_node"), make_node("shared_node")],
                    extensions: vec![
                        make_ext("ext_fore", Some("__board__")),
                        make_ext("ext_dup", None),
                    ],
                    ..TwinSceneDocument::default()
                }),
            }),
            backboard: Some(BoardLayerStack {
                id: "b-back".to_owned(),
                name: "背景看板".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![make_node("back_node")],
                    extensions: vec![make_ext("ext_back", Some("__board__"))],
                    ..TwinSceneDocument::default()
                }),
            }),
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let script_ids: Vec<String> = extract_lua_scripts_from_state(&state, "")
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(
            script_ids,
            vec!["ext_main", "ext_dup", "ext_fore", "ext_back"]
        );

        let node_ids: Vec<String> = extract_node_snapshots_for_slot(&state, "")
            .into_iter()
            .map(|n| n.node_id)
            .collect();
        assert_eq!(
            node_ids,
            vec!["main_node", "shared_node", "fore_node", "back_node"]
        );
    }

    #[test]
    fn extracts_scripts_from_2d_board_and_embedded_overlay_layers() {
        use digitaltwin_scene::{LayerNode, WidgetCategory, WidgetConfig, WidgetStyle};

        let make_ext = |id: &str| TwinExtensionScript {
            id: id.to_owned(),
            target_node_id: Some("__board__".to_owned()),
            name: id.to_owned(),
            enabled: true,
            code: "function on_tick() end".to_owned(),
        };
        let make_node = |id: &str| TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            ..TwinSceneNode::default()
        };
        let make_embedded_layer = |layer_id: &str, script_id: &str, node_id: &str| LayerNode {
            id: layer_id.to_owned(),
            name: layer_id.to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [2.0, 1.0, 1.0],
            color: [0.2, 0.6, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: Some(Box::new(BoardLayerStack {
                id: format!("slot-{layer_id}"),
                name: layer_id.to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![make_node(node_id)],
                    extensions: vec![make_ext(script_id)],
                    ..TwinSceneDocument::default()
                }),
            })),
            node_ext: None,
        };

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-2d".to_owned(),
                name: "二维主看板".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    extensions: vec![make_ext("ext_2d_board")],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: Some(BoardLayerStack {
                id: "b-fore".to_owned(),
                name: "前景看板".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![make_embedded_layer(
                    "fore-3d-slot",
                    "ext_fore_embedded",
                    "fore_emb_node",
                )],
                twin_scene_doc: Some(TwinSceneDocument {
                    extensions: vec![make_ext("ext_fore_board")],
                    ..TwinSceneDocument::default()
                }),
            }),
            backboard: Some(BoardLayerStack {
                id: "b-back".to_owned(),
                name: "背景看板".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![make_embedded_layer(
                    "back-3d-slot",
                    "ext_back_embedded",
                    "back_emb_node",
                )],
                twin_scene_doc: Some(TwinSceneDocument {
                    extensions: vec![make_ext("ext_back_board")],
                    ..TwinSceneDocument::default()
                }),
            }),
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let script_ids: Vec<String> = extract_lua_scripts_from_state(&state, "")
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(
            script_ids,
            vec![
                "ext_2d_board",
                "ext_fore_board",
                "ext_fore_embedded",
                "ext_back_board",
                "ext_back_embedded",
            ]
        );
        let node_ids: Vec<String> = extract_node_snapshots_for_slot(&state, "")
            .into_iter()
            .map(|n| n.node_id)
            .collect();
        assert_eq!(node_ids, vec!["fore_emb_node", "back_emb_node"]);
        assert_eq!(
            extract_lua_scripts_from_state(&state, "fore-3d-slot")
                .into_iter()
                .map(|s| s.id)
                .collect::<Vec<_>>(),
            vec!["ext_fore_embedded"]
        );
    }
}
