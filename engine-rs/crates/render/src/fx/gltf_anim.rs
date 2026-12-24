//! glTF animation playback (`F14.1`, `P13`, `E6`).
//!
//! Binds `AnimationGraph::from_clips`, `AnimationGraphHandle`, speed/loop/subframes,
//! `go-frame` seeking, and child `kitPieceType == "animation"` nodes on `GltfModel`
//! entities when Bevy fires `On<WorldInstanceReady>`.

use std::time::Duration;

use bevy::{
    animation::{
        AnimationClip, AnimationPlayer, AnimationTargetId, RepeatAnimation,
        graph::{AnimationGraph, AnimationGraphHandle, AnimationNodeIndex},
        transition::AnimationTransitions,
    },
    camera::primitives::MeshAabb,
    ecs::system::SystemParam,
    gltf::Gltf,
    mesh::{
        Indices, PrimitiveTopology, VertexAttributeValues,
        skinning::{SkinnedMesh, SkinnedMeshInverseBindposes},
    },
    platform::collections::{HashMap, HashSet},
    prelude::*,
    world_serialization::WorldInstanceReady,
};
use digitaltwin_scene::{
    TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
};

use crate::{models::gltf_loader::PendingGltfModel, scene3d::TwinSceneEntity};

use super::{FxDiagnosticCode, FxDiagnostics, prop_bool, prop_f32, prop_str};

const DEFAULT_FPS: f32 = 30.0;

/// Articulated part category driven by procedural idle animation for `people-animals` (`F14.1`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProceduralIdlePartKind {
    Head,
    Torso,
    ArmLeft,
    ArmRight,
    LegLeft,
    LegRight,
    WingLeft,
    WingRight,
    FinLeft,
    FinRight,
    Tail,
}

/// Bound descendant part driven by [`step_gltf_subframes`] when glTF has no keyframed clips.
#[derive(Debug, Clone)]
pub struct ProceduralIdlePart {
    pub entity: Entity,
    pub base_translation: Vec3,
    pub base_rotation: Quat,
    pub pivot_local: Vec3,
    pub kind: ProceduralIdlePartKind,
}

/// 11-joint GPU [`SkinnedMesh`] procedural bipedal rig attached to unified HD `Human_Body` GLBs
/// (`operator`, `suit-man`, `cleanroom-suit`, `male-student`, `female-student`) so layered
/// garments/helmets/shoes deform lock-step with realistic idle/walk/run locomotion.
#[derive(Debug, Clone)]
pub struct ProceduralHumanRig {
    /// Ordered joint entities:
    /// `[Hips, Spine, Head, UpperArmL, ForearmL, UpperArmR, ForearmR, ThighL, ShinL, ThighR, ShinR]`.
    pub joints: [Entity; 11],
    /// Local bind-pose translations for each joint relative to its parent joint.
    pub base_translations: [Vec3; 11],
    /// Measured character height in meters.
    pub height: f32,
}

/// Axle-pivoted vehicle wheel mesh driven by path-animation linear speed (`ω = v / r`).
#[derive(Debug, Clone)]
pub struct ProceduralWheelPart {
    pub entity: Entity,
    pub base_translation: Vec3,
    pub base_rotation: Quat,
    pub pivot_local: Vec3,
    pub radius: f32,
    pub angle_rad: f32,
}

/// Hub-pivoted aircraft/drone/eVTOL rotor blade or propeller mesh.
#[derive(Debug, Clone)]
pub struct ProceduralRotorPart {
    pub entity: Entity,
    pub base_translation: Vec3,
    pub base_rotation: Quat,
    pub pivot_local: Vec3,
    pub axis: Vec3,
    pub angular_speed: f32,
}

/// Ship/vessel hull parts driven coherently as one rigid body with subtle heave/pitch/roll wave sway.
#[derive(Debug, Clone)]
pub struct ProceduralVesselSway {
    /// Direct glTF root/hull child entities `(entity, base_translation, base_rotation)`.
    pub parts: Vec<(Entity, Vec3, Quat)>,
}

/// Per-clip playback settings derived from an `animation` child node (for multi-track models
/// such as `水轮机` or `采油机`).
#[derive(Debug, Clone)]
pub struct GltfAnimTrackConfig {
    pub clip_name: String,
    pub playing: bool,
    pub loop_anim: bool,
    pub speed: f32,
    pub subframes: bool,
    pub from_frame: f32,
    pub to_frame: f32,
    pub go_frame: Option<f32>,
    pub fps: f32,
}

/// Resolved graph node + subframe clamp state for a concurrently playing track.
#[derive(Debug, Clone)]
pub struct BoundAnimTrack {
    pub node_index: AnimationNodeIndex,
    pub loop_anim: bool,
    pub subframes: bool,
    pub from_frame: f32,
    pub to_frame: f32,
    pub fps: f32,
}

/// Component attached to a `GltfModel` root entity configuring glTF skeletal/transform playback.
#[derive(Component, Debug, Clone)]
pub struct GltfAnimConfig {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Source scene node ID.
    pub node_id: String,
    /// Ordered animation clip names requested on the node (`TwinNodePayload::GltfModel`).
    pub clip_names: Vec<String>,
    /// Explicitly active clip name (`active_clip` or `"animation-name"`).
    pub active_clip: Option<String>,
    /// Whether playback starts immediately (`play-animation`).
    pub playing: bool,
    /// Whether the clip loops (`animation-loop`).
    pub loop_anim: bool,
    /// Playback speed multiplier (`animation-speed`).
    pub speed: f32,
    /// Subframe clamping mode (`animation-subframes`).
    pub subframes: bool,
    /// Start frame index (`animation-from`).
    pub from_frame: f32,
    /// End frame index (`animation-to`).
    pub to_frame: f32,
    /// Optional explicit frame jump (`animation-go-frame`).
    pub go_frame: Option<f32>,
    /// Total animation frames configured in ShanHaiBi (`animation-count-frame`).
    pub count_frame: f32,
    /// Source animation frame rate (`animationFps` / `fps`).
    pub fps: f32,
    /// Optional descendant mesh/group name for procedural transform animation (e.g. `"center"`).
    pub target_mesh_name: Option<String>,
    /// Per-clip settings collected from all child `animation` nodes for multi-track playback.
    pub tracks: Vec<GltfAnimTrackConfig>,
    /// Resolved Bevy graph handle once instantiated.
    pub graph: Option<Handle<AnimationGraph>>,
    /// Graph node indices corresponding to loaded clips.
    pub node_indices: Vec<AnimationNodeIndex>,
    /// Loaded named animation clip labels matching `node_indices`.
    pub loaded_clip_names: Vec<String>,
    /// Currently playing index within `node_indices`.
    pub active_node_index: usize,
    /// Concurrently playing disjoint tracks bound onto `AnimationPlayer`.
    pub active_tracks: Vec<BoundAnimTrack>,
    /// Duration of the active clip in seconds (if resolved).
    pub clip_duration_sec: f32,
    /// Resolved descendant entities & base rotations driven by procedural rotor rotation when glTF has no clips.
    pub procedural_targets: Vec<(Entity, Quat)>,
    /// Resolved articulated part descendants driven by procedural idle motion when glTF has no clips.
    pub procedural_idle_parts: Vec<ProceduralIdlePart>,
    /// Accumulated elapsed seconds for procedural rotor rotation / idle motion.
    pub procedural_elapsed_sec: f32,
    /// Lower-cased model URL / slug / preset hint for procedural rig classification.
    pub model_hint: String,
    /// Instantaneous world-space movement speed (m/s) fed by [`crate::fx::path_anim::step_path_animations`].
    pub path_locomotion_speed: Option<f32>,
    /// True while an active [`crate::fx::path_anim::PathAnimationRunner`] is driving this node.
    pub path_driven: bool,
    /// True when driven by a `walk-animation` with speed-threshold clip blending.
    pub path_walk_blending: bool,
    /// Smoothly blended `[idle, walk, run]` weights for bipedal human locomotion.
    pub loco_blend_weights: [f32; 3],
    /// Continuous bipedal gait phase (radians).
    pub gait_phase: f32,
    /// 11-joint GPU-skinned human rig for unified `Human_Body` characters.
    pub procedural_human_rig: Option<ProceduralHumanRig>,
    /// Vehicle wheel assemblies spun around local +X by path movement speed.
    pub procedural_wheels: Vec<ProceduralWheelPart>,
    /// Helicopter/drone/eVTOL rotor blades & propellers spun around local hub axes.
    pub procedural_rotors: Vec<ProceduralRotorPart>,
    /// Accumulated rotor/vessel phase (seconds).
    pub rotor_phase: f32,
    /// Ship/vessel root for gentle wave heave & roll during path movement.
    pub procedural_vessel: Option<ProceduralVesselSway>,
    /// True once `On<WorldInstanceReady>` has bound `AnimationPlayer` or procedural target descendants.
    pub bound: bool,
}

impl Default for GltfAnimConfig {
    fn default() -> Self {
        Self {
            slot: 0,
            node_id: String::new(),
            clip_names: Vec::new(),
            active_clip: None,
            playing: true,
            loop_anim: true,
            speed: 1.0,
            subframes: false,
            from_frame: 0.0,
            to_frame: 0.0,
            go_frame: None,
            count_frame: 432.0,
            fps: DEFAULT_FPS,
            target_mesh_name: None,
            tracks: Vec::new(),
            graph: None,
            node_indices: Vec::new(),
            loaded_clip_names: Vec::new(),
            active_node_index: 0,
            active_tracks: Vec::new(),
            clip_duration_sec: 0.0,
            procedural_targets: Vec::new(),
            procedural_idle_parts: Vec::new(),
            procedural_elapsed_sec: 0.0,
            model_hint: String::new(),
            path_locomotion_speed: None,
            path_driven: false,
            path_walk_blending: false,
            loco_blend_weights: [1.0, 0.0, 0.0],
            gait_phase: 0.0,
            procedural_human_rig: None,
            procedural_wheels: Vec::new(),
            procedural_rotors: Vec::new(),
            rotor_phase: 0.0,
            procedural_vessel: None,
            bound: false,
        }
    }
}

fn is_animation_piece(candidate: &TwinSceneNode) -> bool {
    prop_str(candidate, &["kitPieceType", "pieceType"]).is_some_and(|t| {
        matches!(
            t.trim().to_ascii_lowercase().as_str(),
            "animation" | "animation-player"
        )
    })
}

fn animation_piece_target(candidate: &TwinSceneNode) -> Option<&str> {
    prop_str(
        candidate,
        &[
            "targetNodeId",
            "target_node_id",
            "target-id",
            "targetId",
            "target-node-id",
            "targetGroupId",
            "target_group_id",
        ],
    )
}

fn matches_gltf_target(node: &TwinSceneNode, target: &str) -> bool {
    node.id == target
        || (!node.name.is_empty() && node.name == target)
        || matches!(
            node.extra_props.get("sourceLayerId"),
            Some(TwinPropValue::Str(sid)) if sid == target
        )
}

fn dist_sq_3d(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    let d2 = dx * dx + dy * dy + dz * dz;
    if d2.is_finite() { d2 } else { f32::MAX }
}

fn nearest_gltf_node_id<'a>(piece: &TwinSceneNode, doc: &'a TwinSceneDocument) -> Option<&'a str> {
    doc.nodes
        .iter()
        .filter(|n| n.visible && n.kind == TwinNodeKind::GltfModel)
        .min_by(|a, b| {
            dist_sq_3d(piece.position, a.position)
                .total_cmp(&dist_sq_3d(piece.position, b.position))
        })
        .map(|n| n.id.as_str())
}

fn push_unique_piece<'a>(out: &mut Vec<&'a TwinSceneNode>, candidate: &'a TwinSceneNode) {
    if !out.iter().any(|existing| existing.id == candidate.id) {
        out.push(candidate);
    }
}

fn collect_animation_pieces_for_gltf<'a>(
    node: &'a TwinSceneNode,
    doc: &'a TwinSceneDocument,
) -> Vec<&'a TwinSceneNode> {
    let mut pieces = Vec::new();
    // 1. Direct children in tree (`node.children`) order, then remaining parent_id matches.
    for cid in &node.children {
        if let Some(candidate) = doc.nodes.iter().find(|c| &c.id == cid)
            && is_animation_piece(candidate)
        {
            push_unique_piece(&mut pieces, candidate);
        }
    }
    for candidate in &doc.nodes {
        if candidate.parent_id.as_deref() == Some(node.id.as_str()) && is_animation_piece(candidate)
        {
            push_unique_piece(&mut pieces, candidate);
        }
    }
    if !pieces.is_empty() {
        return pieces;
    }

    // 2. Sibling/top-level animation pieces explicitly targeting this GltfModel via `targetNodeId` / `target-id`.
    for candidate in &doc.nodes {
        if is_animation_piece(candidate)
            && animation_piece_target(candidate)
                .is_some_and(|target| matches_gltf_target(node, target))
        {
            push_unique_piece(&mut pieces, candidate);
        }
    }
    if !pieces.is_empty() {
        return pieces;
    }

    // 3. Fallback: sibling/top-level animation piece with empty target binds to nearest GltfModel.
    for candidate in &doc.nodes {
        if !candidate.visible || !is_animation_piece(candidate) {
            continue;
        }
        if animation_piece_target(candidate).is_some() {
            continue;
        }
        let parent_is_other_gltf = candidate.parent_id.as_deref().is_some_and(|pid| {
            doc.nodes
                .iter()
                .any(|p| p.id == pid && p.kind == TwinNodeKind::GltfModel && p.id != node.id)
        });
        if !parent_is_other_gltf && nearest_gltf_node_id(candidate, doc) == Some(node.id.as_str()) {
            push_unique_piece(&mut pieces, candidate);
        }
    }
    pieces
}

fn read_opt_bool(node: &TwinSceneNode, keys: &[&str]) -> Option<bool> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Bool(b)) => return Some(*b),
            Some(TwinPropValue::Int(v)) => return Some(*v != 0),
            Some(TwinPropValue::Str(s)) => {
                let norm = s.trim().to_ascii_lowercase();
                if matches!(norm.as_str(), "true" | "1") {
                    return Some(true);
                }
                if matches!(norm.as_str(), "false" | "0") {
                    return Some(false);
                }
            }
            _ => {}
        }
    }
    None
}

fn read_opt_f32(node: &TwinSceneNode, keys: &[&str]) -> Option<f32> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Float(v)) if v.is_finite() => return Some(*v as f32),
            Some(TwinPropValue::Int(v)) => return Some(*v as f32),
            Some(TwinPropValue::Str(s)) => {
                if let Ok(parsed) = s.trim().parse::<f32>()
                    && parsed.is_finite()
                {
                    return Some(parsed);
                }
            }
            _ => {}
        }
    }
    None
}

fn extract_model_hint(node: &TwinSceneNode) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(TwinNodePayload::GltfModel { model_url, .. }) = &node.payload
        && !model_url.trim().is_empty()
    {
        parts.push(model_url.trim());
    }
    for key in [
        "modelUrl",
        "gltfUrl",
        "modellibSlug",
        "modellibItemId",
        "presetId",
        "configSchema",
    ] {
        if let Some(val) = prop_str(node, &[key]) {
            parts.push(val);
        }
    }
    if !node.name.trim().is_empty() {
        parts.push(node.name.trim());
    }
    parts.join(" ").to_ascii_lowercase()
}

fn is_vehicle_or_character_hint(hint: &str) -> bool {
    hint.contains("/kits/modellib/glb/vehicles/")
        || hint.contains("/kits/modellib/glb/people-animals/")
        || hint.contains("/kits/modellib/glb/ai-samples/bus.glb")
        || hint.contains("/kits/modellib/glb/ai-samples/cat.glb")
        || hint.contains("/kits/modellib/glb/military-kit/")
        || hint.contains("people-animals")
        || hint.contains("3d-modellib-vehicles-")
        || hint.contains("3d-lib-")
}

fn is_path_animation_target(node: &TwinSceneNode, doc: &TwinSceneDocument) -> bool {
    doc.nodes.iter().any(|candidate| {
        if candidate.kind != TwinNodeKind::PathAnimation {
            return false;
        }
        if let Some(TwinNodePayload::PathAnimation { target_node_id, .. }) = &candidate.payload
            && !target_node_id.is_empty()
            && matches_gltf_target(node, target_node_id)
        {
            return true;
        }
        prop_str(
            candidate,
            &["targetNodeId", "target-id", "targetId", "target_node_id"],
        )
        .is_some_and(|tid| matches_gltf_target(node, tid))
            || candidate.parent_id.as_deref() == Some(node.id.as_str())
    })
}

/// Builds a [`GltfAnimConfig`] from a `GltfModel` node and any child or targeted/nearest
/// `kitPieceType == "animation"` node (`F14.1`, `P13`), returning `None` only if the node has
/// no animation configuration, is not a vehicle/character asset, and is not targeted by a path.
#[must_use]
pub fn build_gltf_anim_config(
    slot: usize,
    node: &TwinSceneNode,
    doc: &TwinSceneDocument,
) -> Option<GltfAnimConfig> {
    let (payload_clips, payload_active) = match &node.payload {
        Some(TwinNodePayload::GltfModel {
            animation_clips,
            active_clip,
            ..
        }) => (animation_clips.clone(), active_clip.clone()),
        _ => (Vec::new(), None),
    };
    let model_hint = extract_model_hint(node);
    let anim_pieces = collect_animation_pieces_for_gltf(node, doc);
    let anim_child = anim_pieces
        .iter()
        .copied()
        .find(|candidate| {
            candidate.visible
                && read_opt_bool(
                    candidate,
                    &["play-animation", "playAnimation", "playing", "autoPlay"],
                )
                .unwrap_or(true)
        })
        .or_else(|| anim_pieces.first().copied());
    let has_anim_props = anim_child.is_some()
        || !payload_clips.is_empty()
        || payload_active.is_some()
        || node.extra_props.contains_key("play-animation")
        || node.extra_props.contains_key("playAnimation")
        || node.extra_props.contains_key("animation-loop")
        || node.extra_props.contains_key("animationLoop")
        || node.extra_props.contains_key("animation-speed")
        || node.extra_props.contains_key("animationSpeed")
        || node.extra_props.contains_key("animation-subframes")
        || node.extra_props.contains_key("animationSubframes")
        || node.extra_props.contains_key("animation-from")
        || node.extra_props.contains_key("animationFrom")
        || node.extra_props.contains_key("startFrame")
        || node.extra_props.contains_key("animation-to")
        || node.extra_props.contains_key("animationTo")
        || node.extra_props.contains_key("endFrame")
        || node.extra_props.contains_key("animation-go-frame");

    if !has_anim_props {
        if is_vehicle_or_character_hint(&model_hint) || is_path_animation_target(node, doc) {
            return Some(GltfAnimConfig {
                slot,
                node_id: node.id.clone(),
                playing: false,
                loop_anim: true,
                speed: 1.0,
                model_hint,
                ..GltfAnimConfig::default()
            });
        }
        return None;
    }

    let src = anim_child.unwrap_or(node);
    let playing = src.visible
        && prop_bool(
            src,
            &["play-animation", "playAnimation", "playing", "autoPlay"],
            prop_bool(node, &["play-animation", "playAnimation", "playing"], true),
        );
    let loop_anim = prop_bool(
        src,
        &["animation-loop", "animationLoop", "loop"],
        prop_bool(node, &["animation-loop", "animationLoop", "loop"], true),
    );
    let speed = prop_f32(
        src,
        &["animation-speed", "animationSpeed", "speed"],
        prop_f32(node, &["animation-speed", "animationSpeed", "speed"], 1.0),
    )
    .clamp(0.0, 100.0);
    let from_frame = prop_f32(
        src,
        &[
            "animation-from",
            "animationFrom",
            "startFrame",
            "start-frame",
            "from",
        ],
        prop_f32(
            node,
            &[
                "animation-from",
                "animationFrom",
                "startFrame",
                "start-frame",
                "from",
            ],
            0.0,
        ),
    );
    let to_frame = prop_f32(
        src,
        &["animation-to", "animationTo", "endFrame", "end-frame", "to"],
        prop_f32(
            node,
            &["animation-to", "animationTo", "endFrame", "end-frame", "to"],
            0.0,
        ),
    );
    let explicit_subframes = read_opt_bool(
        src,
        &["animation-subframes", "animationSubframes", "subframes"],
    )
    .or_else(|| {
        read_opt_bool(
            node,
            &["animation-subframes", "animationSubframes", "subframes"],
        )
    });
    let subframes = explicit_subframes.unwrap_or(
        from_frame.is_finite()
            && to_frame.is_finite()
            && from_frame >= 0.0
            && to_frame > from_frame,
    );
    let go_frame = read_opt_f32(src, &["animation-go-frame", "animationGoFrame", "goFrame"])
        .or_else(|| read_opt_f32(node, &["animation-go-frame", "animationGoFrame", "goFrame"]));
    let count_frame = prop_f32(
        src,
        &["animation-count-frame", "animationCountFrame", "countFrame"],
        prop_f32(
            node,
            &["animation-count-frame", "animationCountFrame", "countFrame"],
            432.0,
        ),
    )
    .clamp(1.0, 100_000.0);
    let fps = prop_f32(
        src,
        &["animationFps", "fps"],
        prop_f32(node, &["animationFps", "fps"], DEFAULT_FPS),
    )
    .clamp(1.0, 240.0);

    let is_people_animals = prop_str(node, &["configSchema", "modellibSlug"])
        .is_some_and(|s| matches!(s, "people-animals-animated" | "people-animals"));

    let target_mesh_name = prop_str(
        src,
        &["targetMeshNode", "animationTargetMesh", "target-mesh-node"],
    )
    .or_else(|| {
        prop_str(
            node,
            &["targetMeshNode", "animationTargetMesh", "target-mesh-node"],
        )
    })
    .map(str::to_owned)
    .or_else(|| {
        if is_people_animals {
            None
        } else {
            anim_child.and_then(|c| {
                c.name
                    .strip_suffix("Action")
                    .filter(|s| s.eq_ignore_ascii_case("center") || s.eq_ignore_ascii_case("rotor"))
                    .map(str::to_owned)
            })
        }
    })
    .or_else(|| {
        let model_hint =
            prop_str(node, &["presetId", "modellibItemId", "modelUrl", "gltfUrl"]).unwrap_or("");
        if model_hint.contains("wind-turbine") || node.name.contains("风力发电机") {
            Some("center".to_owned())
        } else {
            None
        }
    });

    let active_clip = prop_str(src, &["animation-name", "activeClip", "clipName", "name"])
        .or_else(|| (anim_child.is_some() && !src.name.is_empty()).then_some(src.name.as_str()))
        .map(str::to_owned)
        .or(payload_active);
    let mut clip_names = Vec::new();
    let mut tracks = Vec::new();
    for piece in &anim_pieces {
        let piece_clip_name =
            prop_str(piece, &["animation-name", "activeClip", "clipName", "name"])
                .or_else(|| (!piece.name.is_empty()).then_some(piece.name.as_str()));
        if let Some(name) = piece_clip_name {
            if !clip_names.iter().any(|existing| existing == name) {
                clip_names.push(name.to_owned());
            }
            let p_playing = piece.visible
                && read_opt_bool(
                    piece,
                    &["play-animation", "playAnimation", "playing", "autoPlay"],
                )
                .unwrap_or(true);
            let p_loop = prop_bool(piece, &["animation-loop", "animationLoop", "loop"], true);
            let p_speed = prop_f32(piece, &["animation-speed", "animationSpeed", "speed"], 1.0)
                .clamp(0.0, 100.0);
            let p_from = prop_f32(
                piece,
                &[
                    "animation-from",
                    "animationFrom",
                    "startFrame",
                    "start-frame",
                    "from",
                ],
                0.0,
            );
            let p_to = prop_f32(
                piece,
                &["animation-to", "animationTo", "endFrame", "end-frame", "to"],
                0.0,
            );
            let p_subframes = read_opt_bool(
                piece,
                &["animation-subframes", "animationSubframes", "subframes"],
            )
            .unwrap_or(p_from.is_finite() && p_to.is_finite() && p_from >= 0.0 && p_to > p_from);
            let p_go = read_opt_f32(
                piece,
                &["animation-go-frame", "animationGoFrame", "goFrame"],
            );
            let p_fps = prop_f32(piece, &["animationFps", "fps"], DEFAULT_FPS).clamp(1.0, 240.0);
            tracks.push(GltfAnimTrackConfig {
                clip_name: name.to_owned(),
                playing: p_playing,
                loop_anim: p_loop,
                speed: p_speed,
                subframes: p_subframes,
                from_frame: p_from,
                to_frame: p_to,
                go_frame: p_go,
                fps: p_fps,
            });
        }
    }
    for name in payload_clips {
        if !clip_names.iter().any(|existing| existing == &name) {
            clip_names.push(name);
        }
    }

    Some(GltfAnimConfig {
        slot,
        node_id: node.id.clone(),
        clip_names,
        active_clip,
        playing,
        loop_anim,
        speed,
        subframes,
        from_frame,
        to_frame,
        go_frame,
        count_frame,
        fps,
        target_mesh_name,
        tracks,
        model_hint,
        ..GltfAnimConfig::default()
    })
}

/// Attaches [`GltfAnimConfig`] onto a newly spawned `GltfModel` entity when animation metadata
/// or a child `kitPieceType == "animation"` node is present.
pub fn attach_gltf_animation_config(
    ecmd: &mut EntityCommands<'_>,
    slot: usize,
    node: &TwinSceneNode,
    doc: &TwinSceneDocument,
) {
    if let Some(cfg) = build_gltf_anim_config(slot, node, doc) {
        ecmd.insert(cfg);
    }
}

/// Grouped system parameters for [`on_gltf_anim_instance_ready`] to stay under Clippy's arg cap.
#[derive(SystemParam)]
pub struct GltfAnimReadyParams<'w, 's> {
    commands: Commands<'w, 's>,
    children_q: Query<'w, 's, &'static Children>,
    parents_q: Query<'w, 's, &'static ChildOf>,
    config_q: Query<
        'w,
        's,
        (
            &'static mut GltfAnimConfig,
            Option<&'static PendingGltfModel>,
        ),
    >,
    players_q: Query<'w, 's, &'static mut AnimationPlayer>,
    names_q: Query<'w, 's, &'static Name>,
    mesh3d_q: Query<'w, 's, Option<&'static Mesh3d>>,
    meshes: Option<ResMut<'w, Assets<Mesh>>>,
    inverse_bindposes: Option<ResMut<'w, Assets<SkinnedMeshInverseBindposes>>>,
    transforms_q: Query<'w, 's, &'static mut Transform>,
    scene_entities_q: Query<'w, 's, (), With<TwinSceneEntity>>,
    gltf_assets: Option<Res<'w, Assets<Gltf>>>,
    clip_assets: Option<Res<'w, Assets<AnimationClip>>>,
    graphs: Option<ResMut<'w, Assets<AnimationGraph>>>,
    diagnostics: Option<ResMut<'w, FxDiagnostics>>,
}

fn procedural_window_sec(cfg: &GltfAnimConfig) -> (f32, f32, f32) {
    let fps = cfg.fps.max(1.0);
    let total_sec = (cfg.count_frame.max(1.0)) / fps;
    if cfg.subframes && cfg.to_frame > cfg.from_frame && cfg.from_frame >= 0.0 {
        let min_sec = cfg.from_frame / fps;
        let max_sec = (cfg.to_frame / fps).max(min_sec + 0.001);
        (total_sec, min_sec, max_sec)
    } else {
        (total_sec, 0.0, total_sec)
    }
}

fn procedural_angle_from_elapsed(cfg: &GltfAnimConfig, elapsed_sec: f32) -> f32 {
    let (total_sec, _, _) = procedural_window_sec(cfg);
    (elapsed_sec / total_sec.max(0.001)) * std::f32::consts::TAU
}

fn classify_idle_part_name(name: &str) -> Option<ProceduralIdlePartKind> {
    let norm = name.trim().to_ascii_lowercase();
    if norm.ends_with("_head") || norm.ends_with("_helmet") || norm.ends_with("_visor") {
        Some(ProceduralIdlePartKind::Head)
    } else if norm.ends_with("_torso")
        || norm.ends_with("_body")
        || norm.ends_with("_backpack")
        || norm.ends_with("_book")
    {
        Some(ProceduralIdlePartKind::Torso)
    } else if norm.ends_with("_arm_l") {
        Some(ProceduralIdlePartKind::ArmLeft)
    } else if norm.ends_with("_arm_r") {
        Some(ProceduralIdlePartKind::ArmRight)
    } else if norm.ends_with("_leg_l") || norm.ends_with("_leg_fl") || norm.ends_with("_leg_br") {
        Some(ProceduralIdlePartKind::LegLeft)
    } else if norm.ends_with("_leg_r") || norm.ends_with("_leg_fr") || norm.ends_with("_leg_bl") {
        Some(ProceduralIdlePartKind::LegRight)
    } else if norm.ends_with("_wing_l") {
        Some(ProceduralIdlePartKind::WingLeft)
    } else if norm.ends_with("_wing_r") {
        Some(ProceduralIdlePartKind::WingRight)
    } else if norm.ends_with("_fin_l") {
        Some(ProceduralIdlePartKind::FinLeft)
    } else if norm.ends_with("_fin_r") {
        Some(ProceduralIdlePartKind::FinRight)
    } else if norm.ends_with("_tail") {
        Some(ProceduralIdlePartKind::Tail)
    } else {
        None
    }
}

fn resolve_descendant_mesh_aabb(
    ent: Entity,
    children_q: &Query<&Children>,
    mesh3d_q: &Query<Option<&Mesh3d>>,
    meshes: Option<&Assets<Mesh>>,
) -> Option<(Vec3, Vec3)> {
    let meshes = meshes?;
    let direct_mesh = mesh3d_q.get(ent).ok().flatten().map(|m| &m.0);
    let child_mesh = if direct_mesh.is_none() {
        children_q.get(ent).ok().and_then(|children| {
            children
                .iter()
                .find_map(|c| mesh3d_q.get(c).ok().flatten().map(|m| &m.0))
        })
    } else {
        None
    };
    let aabb = direct_mesh
        .or(child_mesh)
        .and_then(|h| meshes.get(h))
        .and_then(|mesh| mesh.get_aabb())?;
    Some((Vec3::from(aabb.center), Vec3::from(aabb.half_extents)))
}

fn compute_procedural_idle_pivot(
    kind: ProceduralIdlePartKind,
    tf_translation: Vec3,
    mesh_aabb: Option<(Vec3, Vec3)>,
) -> Vec3 {
    if tf_translation.length_squared() > 1e-4 {
        return Vec3::ZERO;
    }
    let Some((center, half)) = mesh_aabb else {
        return Vec3::ZERO;
    };
    match kind {
        ProceduralIdlePartKind::Head => center + Vec3::new(0.0, -half.y * 0.7, 0.0),
        ProceduralIdlePartKind::Torso => center,
        ProceduralIdlePartKind::ArmLeft | ProceduralIdlePartKind::ArmRight => {
            center + Vec3::new(0.0, half.y * 0.7, 0.0)
        }
        ProceduralIdlePartKind::LegLeft | ProceduralIdlePartKind::LegRight => {
            center + Vec3::new(0.0, half.y * 0.75, 0.0)
        }
        ProceduralIdlePartKind::WingLeft
        | ProceduralIdlePartKind::WingRight
        | ProceduralIdlePartKind::FinLeft
        | ProceduralIdlePartKind::FinRight => {
            let inward = -center.x.signum() * half.x * 0.75;
            Vec3::new(center.x + inward, center.y, center.z)
        }
        ProceduralIdlePartKind::Tail => center + Vec3::new(0.0, 0.0, half.z * 0.7),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProceduralMotionStyle {
    Idle,
    Walk,
    Run,
    Down,
    Inspect,
    BirdAction,
}

fn resolve_procedural_motion_style(active_clip: Option<&str>) -> ProceduralMotionStyle {
    let norm = active_clip.unwrap_or("").trim().to_ascii_lowercase();
    if norm.contains("run") {
        ProceduralMotionStyle::Run
    } else if norm.contains("walk") {
        ProceduralMotionStyle::Walk
    } else if norm.contains("down") {
        ProceduralMotionStyle::Down
    } else if norm.contains("inspect") {
        ProceduralMotionStyle::Inspect
    } else if norm.contains("action") {
        ProceduralMotionStyle::BirdAction
    } else {
        ProceduralMotionStyle::Idle
    }
}

fn apply_procedural_idle_pose(
    part: &ProceduralIdlePart,
    style: ProceduralMotionStyle,
    phase: f32,
    tf: &mut Transform,
) {
    let (extra_offset, delta_rot) = match style {
        ProceduralMotionStyle::Walk => {
            let p = phase * 2.0;
            let s = p.sin();
            match part.kind {
                ProceduralIdlePartKind::Torso => (
                    Vec3::new(0.0, 0.025 * (p * 2.0).cos().abs(), 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.04 * s, 0.05, 0.0),
                ),
                ProceduralIdlePartKind::Head => (
                    Vec3::new(0.0, 0.015 * (p * 2.0).cos().abs(), 0.0),
                    Quat::from_rotation_y(-0.04 * s),
                ),
                ProceduralIdlePartKind::ArmLeft => (Vec3::ZERO, Quat::from_rotation_x(-0.36 * s)),
                ProceduralIdlePartKind::ArmRight => (Vec3::ZERO, Quat::from_rotation_x(0.36 * s)),
                ProceduralIdlePartKind::LegLeft => (Vec3::ZERO, Quat::from_rotation_x(0.42 * s)),
                ProceduralIdlePartKind::LegRight => (Vec3::ZERO, Quat::from_rotation_x(-0.42 * s)),
                _ => (Vec3::ZERO, Quat::IDENTITY),
            }
        }
        ProceduralMotionStyle::Run => {
            let p = phase * 3.5;
            let s = p.sin();
            match part.kind {
                ProceduralIdlePartKind::Torso => (
                    Vec3::new(0.0, 0.045 * (p * 2.0).cos().abs(), 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.06 * s, 0.16, 0.0),
                ),
                ProceduralIdlePartKind::Head => (
                    Vec3::new(0.0, 0.025 * (p * 2.0).cos().abs(), 0.0),
                    Quat::from_rotation_x(-0.08),
                ),
                ProceduralIdlePartKind::ArmLeft => (Vec3::ZERO, Quat::from_rotation_x(-0.68 * s)),
                ProceduralIdlePartKind::ArmRight => (Vec3::ZERO, Quat::from_rotation_x(0.68 * s)),
                ProceduralIdlePartKind::LegLeft => (Vec3::ZERO, Quat::from_rotation_x(0.72 * s)),
                ProceduralIdlePartKind::LegRight => (Vec3::ZERO, Quat::from_rotation_x(-0.72 * s)),
                _ => (Vec3::ZERO, Quat::IDENTITY),
            }
        }
        ProceduralMotionStyle::Down => {
            let breath = (phase * 2.0).sin();
            match part.kind {
                ProceduralIdlePartKind::Torso => (
                    Vec3::new(0.0, -0.09 + 0.008 * breath, 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.0, 0.34 + 0.02 * breath, 0.0),
                ),
                ProceduralIdlePartKind::Head => (
                    Vec3::new(0.0, -0.08 + 0.006 * breath, 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.06 * phase.sin(), -0.14, 0.0),
                ),
                ProceduralIdlePartKind::ArmLeft => {
                    (Vec3::ZERO, Quat::from_rotation_x(0.22 + 0.03 * breath))
                }
                ProceduralIdlePartKind::ArmRight => {
                    (Vec3::ZERO, Quat::from_rotation_x(0.22 - 0.03 * breath))
                }
                ProceduralIdlePartKind::LegLeft | ProceduralIdlePartKind::LegRight => {
                    (Vec3::ZERO, Quat::from_rotation_x(-0.28))
                }
                ProceduralIdlePartKind::Tail => {
                    (Vec3::ZERO, Quat::from_rotation_y(0.18 * phase.sin()))
                }
                _ => (Vec3::ZERO, Quat::IDENTITY),
            }
        }
        ProceduralMotionStyle::Inspect => {
            let scan = phase.sin();
            match part.kind {
                ProceduralIdlePartKind::Torso => (
                    Vec3::new(0.0, 0.01 * (phase * 2.0).sin(), 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.05 * scan, 0.08, 0.0),
                ),
                ProceduralIdlePartKind::Head => (
                    Vec3::new(0.0, 0.008 * (phase * 2.0).sin(), 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.35 * scan, 0.12 * (phase * 2.0).cos(), 0.0),
                ),
                ProceduralIdlePartKind::ArmRight => (
                    Vec3::ZERO,
                    Quat::from_euler(EulerRot::XYZ, -0.55 + 0.08 * (phase * 2.0).sin(), 0.0, -0.1),
                ),
                ProceduralIdlePartKind::ArmLeft => (Vec3::ZERO, Quat::from_rotation_x(0.08 * scan)),
                _ => (Vec3::ZERO, Quat::IDENTITY),
            }
        }
        ProceduralMotionStyle::BirdAction => {
            let flap = (phase * 4.0).sin();
            match part.kind {
                ProceduralIdlePartKind::Torso => (
                    Vec3::new(0.0, 0.03 * (phase * 4.0).cos(), 0.0),
                    Quat::from_rotation_x(0.05 * flap),
                ),
                ProceduralIdlePartKind::Head => (
                    Vec3::new(0.0, 0.02 * (phase * 4.0).cos(), 0.0),
                    Quat::from_euler(EulerRot::YXZ, 0.12 * phase.sin(), -0.05 * flap, 0.0),
                ),
                ProceduralIdlePartKind::WingLeft => {
                    (Vec3::ZERO, Quat::from_rotation_z(0.52 * flap))
                }
                ProceduralIdlePartKind::WingRight => {
                    (Vec3::ZERO, Quat::from_rotation_z(-0.52 * flap))
                }
                ProceduralIdlePartKind::Tail => (Vec3::ZERO, Quat::from_rotation_x(0.18 * flap)),
                _ => (Vec3::ZERO, Quat::IDENTITY),
            }
        }
        ProceduralMotionStyle::Idle => match part.kind {
            ProceduralIdlePartKind::Torso => (
                Vec3::new(0.0, 0.015 * (phase * 2.0).sin(), 0.0),
                Quat::from_rotation_y(0.025 * phase.sin()),
            ),
            ProceduralIdlePartKind::Head => (
                Vec3::new(0.0, 0.01 * (phase * 2.0).sin(), 0.0),
                Quat::from_euler(
                    EulerRot::YXZ,
                    0.09 * phase.sin(),
                    0.045 * (phase * 2.0).sin(),
                    0.0,
                ),
            ),
            ProceduralIdlePartKind::ArmLeft => (
                Vec3::ZERO,
                Quat::from_euler(
                    EulerRot::XYZ,
                    0.14 * phase.sin(),
                    0.0,
                    0.03 * (phase * 2.0).cos(),
                ),
            ),
            ProceduralIdlePartKind::ArmRight => (
                Vec3::ZERO,
                Quat::from_euler(
                    EulerRot::XYZ,
                    -0.14 * phase.sin(),
                    0.0,
                    -0.03 * (phase * 2.0).cos(),
                ),
            ),
            ProceduralIdlePartKind::LegLeft => {
                (Vec3::ZERO, Quat::from_rotation_x(-0.06 * phase.sin()))
            }
            ProceduralIdlePartKind::LegRight => {
                (Vec3::ZERO, Quat::from_rotation_x(0.06 * phase.sin()))
            }
            ProceduralIdlePartKind::WingLeft => (
                Vec3::ZERO,
                Quat::from_rotation_z(0.28 * (phase * 3.0).sin()),
            ),
            ProceduralIdlePartKind::WingRight => (
                Vec3::ZERO,
                Quat::from_rotation_z(-0.28 * (phase * 3.0).sin()),
            ),
            ProceduralIdlePartKind::FinLeft => (
                Vec3::ZERO,
                Quat::from_rotation_y(0.22 * (phase * 3.0).sin()),
            ),
            ProceduralIdlePartKind::FinRight => (
                Vec3::ZERO,
                Quat::from_rotation_y(-0.22 * (phase * 3.0).sin()),
            ),
            ProceduralIdlePartKind::Tail => (
                Vec3::ZERO,
                Quat::from_rotation_y(0.26 * (phase * 3.0).sin()),
            ),
        },
    };
    tf.rotation = part.base_rotation * delta_rot;
    tf.translation =
        part.base_translation + extra_offset + (part.pivot_local - delta_rot * part.pivot_local);
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let denom = (edge1 - edge0).max(1e-5);
    let t = ((x - edge0) / denom).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HumanMeshSkinRole {
    /// Body skin or gloves: arms/hands occupy `ax >= 0.138, yn in [0.37, 0.80]`,
    /// while lower legs/ankles (e.g. `male-student`) sit below `yn < 0.35`.
    SkinOrGlove,
    /// Dress shirt collars & wrist cuffs (`西装男_shirt`): narrow collar (`ax <= 0.11`) stays on
    /// Spine while full cuffs (`ax >= 0.14`) track wrists lock-step; never bound to thighs.
    ShirtOrCuff,
    /// Narrow-framed upper garments (`女学生_blouse`): torso-to-sleeve valley sits at `ax = 0.15..0.18`,
    /// never bound to thighs.
    UpperGarmentNarrow,
    /// Broad-framed upper garments (`torso`, `suit`, `tee`, `coat`, `jacket`): arms + spine/hips only,
    /// never bound to thighs so hems/cuffs never stretch toward backward-swinging legs.
    UpperGarment,
    /// Lower-body, core accessories, or head meshes (`pants`, `belt`, `shoes`, `vest`,
    /// `reflective`, `backpack`, `helmet`, `hair`, `eyes`): never bound to arms.
    LowerOrAccessory,
    /// Generic fallback for unknown unified human meshes.
    FullBodyDefault,
}

#[inline]
fn classify_human_mesh_skin_role(name: &str) -> HumanMeshSkinRole {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return HumanMeshSkinRole::FullBodyDefault;
    }
    const LOWER_OR_ACCESSORY: &[&str] = &[
        "pants",
        "belt",
        "shoes",
        "boot",
        "vest",
        "reflective",
        "buttons",
        "tie",
        "zipper",
        "backpack",
        "helmet",
        "hair",
        "mask",
        "visor",
        "eyebrow",
        "eye",
        "skirt",
        "shorts",
    ];
    if LOWER_OR_ACCESSORY.iter().any(|tok| lower.contains(tok)) {
        return HumanMeshSkinRole::LowerOrAccessory;
    }
    const SKIN_OR_GLOVE: &[&str] = &["female_v", "male_v", "geo-body", "gloves", "glove", "hand"];
    if SKIN_OR_GLOVE.iter().any(|tok| lower.contains(tok)) {
        return HumanMeshSkinRole::SkinOrGlove;
    }
    if lower.contains("shirt") {
        return HumanMeshSkinRole::ShirtOrCuff;
    }
    if lower.contains("blouse") {
        return HumanMeshSkinRole::UpperGarmentNarrow;
    }
    const UPPER_GARMENT: &[&str] = &["torso", "suit", "tee", "coat", "jacket"];
    if UPPER_GARMENT.iter().any(|tok| lower.contains(tok)) {
        return HumanMeshSkinRole::UpperGarment;
    }
    HumanMeshSkinRole::FullBodyDefault
}

/// Computes continuous spatial 11-joint skinning weights for unified HD anatomical human meshes
/// (`Human_Body` + layered garments/shoes/helmet/eyes) so overlapping layers deform lock-step.
///
/// Joint layout:
/// `0=Hips, 1=Spine, 2=Head, 3=UpperArmL, 4=ForearmL, 5=UpperArmR, 6=ForearmR,
///  7=ThighL, 8=ShinL, 9=ThighR, 10=ShinR`.
#[must_use]
pub fn compute_human_skin_weights(pos: [f32; 3], min_y: f32, height: f32) -> ([u16; 4], [f32; 4]) {
    compute_human_skin_weights_for_role(pos, min_y, height, HumanMeshSkinRole::FullBodyDefault)
}

#[must_use]
fn compute_human_skin_weights_for_role(
    pos: [f32; 3],
    min_y: f32,
    height: f32,
    role: HumanMeshSkinRole,
) -> ([u16; 4], [f32; 4]) {
    compute_human_skin_weights_for_role_override(pos, min_y, height, role, None)
}

#[must_use]
fn compute_human_skin_weights_for_role_override(
    pos: [f32; 3],
    min_y: f32,
    height: f32,
    role: HumanMeshSkinRole,
    forced_arm: Option<bool>,
) -> ([u16; 4], [f32; 4]) {
    let h = height.max(0.5);
    let s = h / 1.76;
    let yn = ((pos[1] - min_y) / h).clamp(0.0, 1.05);
    let x_norm = pos[0] / s;
    let ax = x_norm.abs();

    let mut weights = [0.0_f32; 11];

    let w_arm = match forced_arm {
        Some(true) => 1.0,
        Some(false) => 0.0,
        None => match role {
            HumanMeshSkinRole::LowerOrAccessory => 0.0,
            HumanMeshSkinRole::SkinOrGlove | HumanMeshSkinRole::ShirtOrCuff => {
                let arm_x = smoothstep(0.115, 0.138, ax);
                let arm_y = smoothstep(0.34, 0.37, yn) * (1.0 - smoothstep(0.80, 0.85, yn));
                (arm_x * arm_y).clamp(0.0, 1.0)
            }
            HumanMeshSkinRole::UpperGarmentNarrow => {
                let arm_x = smoothstep(0.158, 0.186, ax);
                let arm_y = smoothstep(0.36, 0.42, yn) * (1.0 - smoothstep(0.81, 0.86, yn));
                (arm_x * arm_y).clamp(0.0, 1.0)
            }
            HumanMeshSkinRole::UpperGarment => {
                let arm_x = smoothstep(0.165, 0.204, ax);
                let arm_y = smoothstep(0.36, 0.42, yn) * (1.0 - smoothstep(0.81, 0.86, yn));
                (arm_x * arm_y).clamp(0.0, 1.0)
            }
            HumanMeshSkinRole::FullBodyDefault => {
                let arm_x = smoothstep(0.155, 0.195, ax);
                let arm_y = smoothstep(0.32, 0.40, yn) * (1.0 - smoothstep(0.81, 0.86, yn));
                (arm_x * arm_y).clamp(0.0, 1.0)
            }
        },
    };
    if w_arm > 1e-4 {
        let forearm_t = 1.0 - smoothstep(0.61, 0.69, yn);
        let upper_w = w_arm * (1.0 - forearm_t);
        let lower_w = w_arm * forearm_t;
        if x_norm >= 0.0 {
            weights[3] += upper_w;
            weights[4] += lower_w;
        } else {
            weights[5] += upper_w;
            weights[6] += lower_w;
        }
    }

    // Legs occupy below pelvis (yn <= 0.56) excluding upper garments & hanging hands/arms.
    let w_leg = if matches!(
        role,
        HumanMeshSkinRole::UpperGarment
            | HumanMeshSkinRole::UpperGarmentNarrow
            | HumanMeshSkinRole::ShirtOrCuff
    ) {
        0.0
    } else {
        ((1.0 - w_arm) * (1.0 - smoothstep(0.47, 0.56, yn))).clamp(0.0, 1.0)
    };
    if w_leg > 1e-4 {
        let left_t = smoothstep(-0.025, 0.025, x_norm);
        let right_t = 1.0 - left_t;
        let shin_t = 1.0 - smoothstep(0.24, 0.31, yn);
        let thigh_t = 1.0 - shin_t;
        weights[7] += w_leg * left_t * thigh_t;
        weights[8] += w_leg * left_t * shin_t;
        weights[9] += w_leg * right_t * thigh_t;
        weights[10] += w_leg * right_t * shin_t;
    }

    // Core (Hips -> Spine -> Head) absorbs remaining weight cleanly.
    let w_core = (1.0 - w_arm - w_leg).max(0.0);
    if w_core > 1e-4 {
        let spine_t = smoothstep(0.54, 0.66, yn);
        let head_t = smoothstep(0.845, 0.895, yn);
        let w_hips = w_core * (1.0 - spine_t);
        let w_upper = w_core * spine_t;
        weights[0] += w_hips;
        weights[1] += w_upper * (1.0 - head_t);
        weights[2] += w_upper * head_t;
    }

    let mut ranked: Vec<(u16, f32)> = weights
        .into_iter()
        .enumerate()
        .filter(|&(_, w)| w > 1e-5)
        .map(|(i, w)| (i as u16, w))
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    ranked.truncate(4);
    let sum: f32 = ranked.iter().map(|(_, w)| *w).sum();
    if sum <= 1e-5 {
        return ([0, 0, 0, 0], [1.0, 0.0, 0.0, 0.0]);
    }
    let mut out_idx = [0_u16; 4];
    let mut out_w = [0.0_f32; 4];
    for (slot, (j, w)) in ranked.into_iter().enumerate() {
        out_idx[slot] = j;
        out_w[slot] = w / sum;
    }
    (out_idx, out_w)
}

fn push_cloned_vertex_attribute(values: &mut VertexAttributeValues, src: usize) {
    match values {
        VertexAttributeValues::Uint8(v) => v.push(v[src]),
        VertexAttributeValues::Uint8x2(v) => v.push(v[src]),
        VertexAttributeValues::Uint8x4(v) => v.push(v[src]),
        VertexAttributeValues::Sint8(v) => v.push(v[src]),
        VertexAttributeValues::Sint8x2(v) => v.push(v[src]),
        VertexAttributeValues::Sint8x4(v) => v.push(v[src]),
        VertexAttributeValues::Unorm8(v) => v.push(v[src]),
        VertexAttributeValues::Unorm8x2(v) => v.push(v[src]),
        VertexAttributeValues::Unorm8x4(v) => v.push(v[src]),
        VertexAttributeValues::Snorm8(v) => v.push(v[src]),
        VertexAttributeValues::Snorm8x2(v) => v.push(v[src]),
        VertexAttributeValues::Snorm8x4(v) => v.push(v[src]),
        VertexAttributeValues::Uint16(v) => v.push(v[src]),
        VertexAttributeValues::Uint16x2(v) => v.push(v[src]),
        VertexAttributeValues::Uint16x4(v) => v.push(v[src]),
        VertexAttributeValues::Sint16(v) => v.push(v[src]),
        VertexAttributeValues::Sint16x2(v) => v.push(v[src]),
        VertexAttributeValues::Sint16x4(v) => v.push(v[src]),
        VertexAttributeValues::Unorm16(v) => v.push(v[src]),
        VertexAttributeValues::Unorm16x2(v) => v.push(v[src]),
        VertexAttributeValues::Unorm16x4(v) => v.push(v[src]),
        VertexAttributeValues::Snorm16(v) => v.push(v[src]),
        VertexAttributeValues::Snorm16x2(v) => v.push(v[src]),
        VertexAttributeValues::Snorm16x4(v) => v.push(v[src]),
        VertexAttributeValues::Float16(v) => v.push(v[src]),
        VertexAttributeValues::Float16x2(v) => v.push(v[src]),
        VertexAttributeValues::Float16x4(v) => v.push(v[src]),
        VertexAttributeValues::Float32(v) => v.push(v[src]),
        VertexAttributeValues::Float32x2(v) => v.push(v[src]),
        VertexAttributeValues::Float32x3(v) => v.push(v[src]),
        VertexAttributeValues::Float32x4(v) => v.push(v[src]),
        VertexAttributeValues::Uint32(v) => v.push(v[src]),
        VertexAttributeValues::Uint32x2(v) => v.push(v[src]),
        VertexAttributeValues::Uint32x3(v) => v.push(v[src]),
        VertexAttributeValues::Uint32x4(v) => v.push(v[src]),
        VertexAttributeValues::Sint32(v) => v.push(v[src]),
        VertexAttributeValues::Sint32x2(v) => v.push(v[src]),
        VertexAttributeValues::Sint32x3(v) => v.push(v[src]),
        VertexAttributeValues::Sint32x4(v) => v.push(v[src]),
        VertexAttributeValues::Float64(v) => v.push(v[src]),
        VertexAttributeValues::Float64x2(v) => v.push(v[src]),
        VertexAttributeValues::Float64x3(v) => v.push(v[src]),
        VertexAttributeValues::Float64x4(v) => v.push(v[src]),
        VertexAttributeValues::Unorm10_10_10_2(v) => v.push(v[src]),
        VertexAttributeValues::Unorm8x4Bgra(v) => v.push(v[src]),
    }
}

/// Remeshed A-pose long-sleeve garments (`西装男_torso`, `女学生_blouse`, `操作员_torso`,
/// `洁净服_suit`) have triangles bridging the side of the ribcage directly to the inner sleeve
/// wall below the armpit. Without topological separation, swinging an arm stretches those bridge
/// triangles into a wide bat-wing web between waist and wrist.
///
/// This splits bridge triangles below `armpit_y` cleanly into two watertight capped walls
/// (an outward torso ribcage cap pinned to `w_arm = 0.0` and an inward sleeve wall cap pinned
/// to `w_arm = 1.0`) while leaving short-sleeve garments (`男学生_tee`) untouched.
fn split_fused_garment_sleeves(
    mesh: &mut Mesh,
    min_y: f32,
    height: f32,
    role: HumanMeshSkinRole,
) -> Option<Vec<Option<bool>>> {
    let x_cut_norm = match role {
        HumanMeshSkinRole::UpperGarment => 0.184_f32,
        HumanMeshSkinRole::UpperGarmentNarrow => 0.165_f32,
        _ => return None,
    };
    if mesh.primitive_topology() != PrimitiveTopology::TriangleList {
        return None;
    }
    let positions: Vec<[f32; 3]> = match mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
        Some(VertexAttributeValues::Float32x3(p)) => p.clone(),
        _ => return None,
    };
    let indices: Vec<usize> = match mesh.indices() {
        Some(Indices::U16(idx)) => idx.iter().map(|&i| i as usize).collect(),
        Some(Indices::U32(idx)) => idx.iter().map(|&i| i as usize).collect(),
        None => return None,
    };
    if indices.len() < 3 || !indices.len().is_multiple_of(3) {
        return None;
    }

    let h = height.max(0.5);
    let s = h / 1.76;
    let x_cut = x_cut_norm * s;
    let armpit_y = min_y + 0.72 * h;
    let long_sleeve_y = min_y + 0.60 * h;

    // Only split long-sleeve garments whose sleeves extend below the chest (skip short-sleeve tees).
    if !positions
        .iter()
        .any(|p| p[0].abs() >= x_cut && p[1] < long_sleeve_y)
    {
        return None;
    }

    let is_sleeve = |v: usize| positions[v][0].abs() >= x_cut;

    let mut bridge_count = 0usize;
    let mut z_sum_torso = [0.0_f32; 2];
    let mut z_cnt_torso = [0usize; 2];
    let mut z_sum_sleeve = [0.0_f32; 2];
    let mut z_cnt_sleeve = [0usize; 2];

    for &[a, b, c] in indices.as_chunks::<3>().0 {
        if a >= positions.len() || b >= positions.len() || c >= positions.len() {
            return None;
        }
        let avg_y = (positions[a][1] + positions[b][1] + positions[c][1]) / 3.0;
        if avg_y >= armpit_y {
            continue;
        }
        let (sa, sb, sc) = (is_sleeve(a), is_sleeve(b), is_sleeve(c));
        if (sa || sb || sc) && !(sa && sb && sc) {
            bridge_count += 1;
            let side = usize::from((positions[a][0] + positions[b][0] + positions[c][0]) >= 0.0);
            for (v, sl) in [(a, sa), (b, sb), (c, sc)] {
                if sl {
                    z_sum_sleeve[side] += positions[v][2];
                    z_cnt_sleeve[side] += 1;
                } else {
                    z_sum_torso[side] += positions[v][2];
                    z_cnt_torso[side] += 1;
                }
            }
        }
    }
    if bridge_count == 0 {
        return None;
    }

    let z_mid_torso = [
        if z_cnt_torso[0] > 0 {
            z_sum_torso[0] / z_cnt_torso[0] as f32
        } else {
            0.0
        },
        if z_cnt_torso[1] > 0 {
            z_sum_torso[1] / z_cnt_torso[1] as f32
        } else {
            0.0
        },
    ];
    let z_mid_sleeve = [
        if z_cnt_sleeve[0] > 0 {
            z_sum_sleeve[0] / z_cnt_sleeve[0] as f32
        } else {
            0.0
        },
        if z_cnt_sleeve[1] > 0 {
            z_sum_sleeve[1] / z_cnt_sleeve[1] as f32
        } else {
            0.0
        },
    ];

    struct ClonedVert {
        src: usize,
        pos: [f32; 3],
        normal: [f32; 3],
        forced_arm: bool,
    }
    let orig_len = positions.len();
    let mut clones: Vec<ClonedVert> = Vec::new();
    let mut torso_clone_map: HashMap<(usize, usize), usize> = HashMap::new();
    let mut sleeve_clone_map: HashMap<(usize, usize), usize> = HashMap::new();
    let mut new_indices: Vec<usize> = Vec::with_capacity(indices.len() + bridge_count * 3);

    for &[a, b, c] in indices.as_chunks::<3>().0 {
        let avg_y = (positions[a][1] + positions[b][1] + positions[c][1]) / 3.0;
        let (sa, sb, sc) = (is_sleeve(a), is_sleeve(b), is_sleeve(c));
        if avg_y < armpit_y && (sa || sb || sc) && !(sa && sb && sc) {
            let side = usize::from((positions[a][0] + positions[b][0] + positions[c][0]) >= 0.0);
            let sign = if side == 1 { 1.0_f32 } else { -1.0_f32 };

            let mut map_torso = |v: usize, sl: bool| -> usize {
                if !sl {
                    return v;
                }
                *torso_clone_map.entry((v, side)).or_insert_with(|| {
                    let idx = orig_len + clones.len();
                    clones.push(ClonedVert {
                        src: v,
                        pos: [
                            sign * (x_cut - 0.006 * s),
                            positions[v][1],
                            z_mid_torso[side],
                        ],
                        normal: [sign, 0.0, 0.0],
                        forced_arm: false,
                    });
                    idx
                })
            };
            let ta = map_torso(a, sa);
            let tb = map_torso(b, sb);
            let tc = map_torso(c, sc);
            new_indices.extend_from_slice(&[ta, tb, tc]);

            let mut map_sleeve = |v: usize, sl: bool| -> usize {
                if sl {
                    return v;
                }
                *sleeve_clone_map.entry((v, side)).or_insert_with(|| {
                    let idx = orig_len + clones.len();
                    clones.push(ClonedVert {
                        src: v,
                        pos: [
                            sign * (x_cut + 0.006 * s),
                            positions[v][1],
                            z_mid_sleeve[side],
                        ],
                        normal: [-sign, 0.0, 0.0],
                        forced_arm: true,
                    });
                    idx
                })
            };
            let la = map_sleeve(a, sa);
            let lb = map_sleeve(b, sb);
            let lc = map_sleeve(c, sc);
            new_indices.extend_from_slice(&[la, lb, lc]);
        } else {
            new_indices.extend_from_slice(&[a, b, c]);
        }
    }

    // Append cloned cap vertices across ALL existing attributes so vertex buffer lengths stay synced.
    for (attr, values) in mesh.attributes_mut() {
        if attr.id == Mesh::ATTRIBUTE_POSITION.id {
            if let VertexAttributeValues::Float32x3(v) = values {
                v.reserve(clones.len());
                for c in &clones {
                    v.push(c.pos);
                }
            }
        } else if attr.id == Mesh::ATTRIBUTE_NORMAL.id {
            if let VertexAttributeValues::Float32x3(v) = values {
                v.reserve(clones.len());
                for c in &clones {
                    v.push(c.normal);
                }
            }
        } else {
            for c in &clones {
                push_cloned_vertex_attribute(values, c.src);
            }
        }
    }

    let final_len = orig_len + clones.len();
    if final_len <= u16::MAX as usize {
        mesh.insert_indices(Indices::U16(
            new_indices.into_iter().map(|i| i as u16).collect(),
        ));
    } else {
        mesh.insert_indices(Indices::U32(
            new_indices.into_iter().map(|i| i as u32).collect(),
        ));
    }

    let mut forced_arm: Vec<Option<bool>> = Vec::with_capacity(final_len);
    for pos in &positions {
        if pos[1] < armpit_y {
            forced_arm.push(Some(pos[0].abs() >= x_cut));
        } else {
            forced_arm.push(None);
        }
    }
    for c in &clones {
        forced_arm.push(Some(c.forced_arm));
    }
    Some(forced_arm)
}

fn try_bind_procedural_human_rig(
    rig_parent: Entity,
    mesh_entities: &[(Entity, Handle<Mesh>, HumanMeshSkinRole)],
    commands: &mut Commands<'_, '_>,
    meshes: Option<&mut Assets<Mesh>>,
    inverse_bindposes: Option<&mut Assets<SkinnedMeshInverseBindposes>>,
) -> Option<ProceduralHumanRig> {
    let meshes = meshes?;
    let ibps = inverse_bindposes?;
    if mesh_entities.is_empty() {
        return None;
    }
    let mut min_y = f32::MAX;
    let mut max_y = f32::MIN;
    for (_, mesh_handle, _) in mesh_entities {
        if let Some(mesh) = meshes.get(mesh_handle)
            && let Some(aabb) = mesh.get_aabb()
        {
            let lo = aabb.center.y - aabb.half_extents.y;
            let hi = aabb.center.y + aabb.half_extents.y;
            if lo.is_finite() {
                min_y = min_y.min(lo);
            }
            if hi.is_finite() {
                max_y = max_y.max(hi);
            }
        }
    }
    if !min_y.is_finite() || !max_y.is_finite() || max_y - min_y < 0.5 {
        min_y = 0.0;
        max_y = 1.75;
    }
    let h = (max_y - min_y).clamp(0.8, 2.5);
    let s = h / 1.76;

    // Bind-pose positions in character local space (+Y up, +Z forward, +X left).
    let bind_pos: [Vec3; 11] = [
        Vec3::new(0.0, min_y + 0.525 * h, 0.0),        // 0: Hips
        Vec3::new(0.0, min_y + 0.660 * h, 0.0),        // 1: Spine
        Vec3::new(0.0, min_y + 0.875 * h, 0.0),        // 2: Head
        Vec3::new(0.185 * s, min_y + 0.815 * h, 0.0),  // 3: UpperArmL
        Vec3::new(0.220 * s, min_y + 0.660 * h, 0.0),  // 4: ForearmL
        Vec3::new(-0.185 * s, min_y + 0.815 * h, 0.0), // 5: UpperArmR
        Vec3::new(-0.220 * s, min_y + 0.660 * h, 0.0), // 6: ForearmR
        Vec3::new(0.095 * s, min_y + 0.510 * h, 0.0),  // 7: ThighL
        Vec3::new(0.100 * s, min_y + 0.275 * h, 0.0),  // 8: ShinL
        Vec3::new(-0.095 * s, min_y + 0.510 * h, 0.0), // 9: ThighR
        Vec3::new(-0.100 * s, min_y + 0.275 * h, 0.0), // 10: ShinR
    ];
    let parent_idx: [Option<usize>; 11] = [
        None,
        Some(0),
        Some(1),
        Some(1),
        Some(3),
        Some(1),
        Some(5),
        Some(0),
        Some(7),
        Some(0),
        Some(9),
    ];
    let mut base_translations = [Vec3::ZERO; 11];
    for i in 0..11 {
        base_translations[i] = match parent_idx[i] {
            Some(p) => bind_pos[i] - bind_pos[p],
            None => bind_pos[i],
        };
    }

    let mut joints = [Entity::PLACEHOLDER; 11];
    for i in 0..11 {
        let parent_ent = match parent_idx[i] {
            Some(p) => joints[p],
            None => rig_parent,
        };
        joints[i] = commands
            .spawn((
                Transform::from_translation(base_translations[i]),
                GlobalTransform::default(),
                ChildOf(parent_ent),
            ))
            .id();
    }

    let ibp_mats: Vec<Mat4> = bind_pos
        .iter()
        .map(|&p| Mat4::from_translation(-p))
        .collect();
    let ibp_handle = ibps.add(SkinnedMeshInverseBindposes::from(ibp_mats));

    for &(mesh_ent, ref mesh_handle, role) in mesh_entities {
        if let Some(mut mesh) = meshes.get_mut(mesh_handle)
            && mesh.attribute(Mesh::ATTRIBUTE_JOINT_INDEX).is_none()
        {
            let forced_arm = split_fused_garment_sleeves(&mut mesh, min_y, h, role);
            if let Some(VertexAttributeValues::Float32x3(positions)) =
                mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            {
                let mut j_indices: Vec<[u16; 4]> = Vec::with_capacity(positions.len());
                let mut j_weights: Vec<[f32; 4]> = Vec::with_capacity(positions.len());
                for (i, &pos) in positions.iter().enumerate() {
                    let arm_override = forced_arm
                        .as_ref()
                        .and_then(|v| v.get(i).copied())
                        .flatten();
                    let (idx, w) = compute_human_skin_weights_for_role_override(
                        pos,
                        min_y,
                        h,
                        role,
                        arm_override,
                    );
                    j_indices.push(idx);
                    j_weights.push(w);
                }
                mesh.insert_attribute(
                    Mesh::ATTRIBUTE_JOINT_INDEX,
                    VertexAttributeValues::Uint16x4(j_indices),
                );
                mesh.insert_attribute(
                    Mesh::ATTRIBUTE_JOINT_WEIGHT,
                    VertexAttributeValues::Float32x4(j_weights),
                );
            }
        }
        commands.entity(mesh_ent).insert(SkinnedMesh {
            inverse_bindposes: ibp_handle.clone(),
            joints: joints.to_vec(),
        });
    }

    Some(ProceduralHumanRig {
        joints,
        base_translations,
        height: h,
    })
}

fn evaluate_human_joint_pose(style: ProceduralMotionStyle, phase: f32) -> (Vec3, [Quat; 11]) {
    let mut rots = [Quat::IDENTITY; 11];
    match style {
        ProceduralMotionStyle::Walk => {
            let s = phase.sin();
            let c = phase.cos();
            let bob = 0.024 * (2.0 * phase).cos().abs() - 0.011;
            rots[0] = Quat::from_euler(EulerRot::YXZ, 0.06 * s, 0.0, 0.025 * s);
            rots[1] = Quat::from_euler(EulerRot::YXZ, -0.09 * s, 0.04, -0.02 * s);
            rots[2] = Quat::from_euler(EulerRot::YXZ, 0.03 * s, -0.02, 0.0);
            // Opposite arm swing (+X rot swings limb backward toward -Z; -X swings forward toward +Z).
            rots[3] = Quat::from_rotation_x(0.36 * s);
            rots[4] = Quat::from_rotation_x(-(0.18 + 0.16 * (-s).max(0.0)));
            rots[5] = Quat::from_rotation_x(-0.36 * s);
            rots[6] = Quat::from_rotation_x(-(0.18 + 0.16 * s.max(0.0)));
            // Alternating legs with anatomically backward knee flexion (+X rot).
            rots[7] = Quat::from_rotation_x(-0.44 * s);
            rots[8] = Quat::from_rotation_x((0.50 * (-c).max(0.0) + 0.05).clamp(0.04, 0.65));
            rots[9] = Quat::from_rotation_x(0.44 * s);
            rots[10] = Quat::from_rotation_x((0.50 * c.max(0.0) + 0.05).clamp(0.04, 0.65));
            (Vec3::new(0.0, bob, 0.0), rots)
        }
        ProceduralMotionStyle::Run => {
            let s = phase.sin();
            let c = phase.cos();
            let bob = 0.052 * (2.0 * phase).cos().abs() - 0.024;
            rots[0] = Quat::from_euler(EulerRot::YXZ, 0.10 * s, 0.04, 0.04 * s);
            rots[1] = Quat::from_euler(EulerRot::YXZ, -0.15 * s, 0.16, -0.03 * s);
            rots[2] = Quat::from_euler(EulerRot::YXZ, 0.05 * s, -0.12, 0.0);
            rots[3] = Quat::from_rotation_x(0.76 * s + 0.08);
            rots[4] = Quat::from_rotation_x(-(0.92 + 0.24 * (-s).max(0.0)));
            rots[5] = Quat::from_rotation_x(-0.76 * s + 0.08);
            rots[6] = Quat::from_rotation_x(-(0.92 + 0.24 * s.max(0.0)));
            rots[7] = Quat::from_rotation_x(-0.80 * s - 0.10);
            rots[8] = Quat::from_rotation_x((1.12 * (-c).max(0.0) + 0.16).clamp(0.14, 1.32));
            rots[9] = Quat::from_rotation_x(0.80 * s - 0.10);
            rots[10] = Quat::from_rotation_x((1.12 * c.max(0.0) + 0.16).clamp(0.14, 1.32));
            (Vec3::new(0.0, bob, 0.0), rots)
        }
        ProceduralMotionStyle::Down => {
            let breath = (phase * 0.5).sin();
            rots[1] = Quat::from_rotation_x(0.28 + 0.02 * breath);
            rots[2] = Quat::from_rotation_x(-0.18);
            rots[3] = Quat::from_rotation_x(-0.24);
            rots[4] = Quat::from_rotation_x(-0.35);
            rots[5] = Quat::from_rotation_x(-0.24);
            rots[6] = Quat::from_rotation_x(-0.35);
            rots[7] = Quat::from_rotation_x(-0.42);
            rots[8] = Quat::from_rotation_x(0.75);
            rots[9] = Quat::from_rotation_x(-0.42);
            rots[10] = Quat::from_rotation_x(0.75);
            (Vec3::new(0.0, -0.12 + 0.008 * breath, 0.0), rots)
        }
        ProceduralMotionStyle::Inspect => {
            let scan = (phase * 0.4).sin();
            rots[1] = Quat::from_euler(EulerRot::YXZ, 0.05 * scan, 0.05, 0.0);
            rots[2] = Quat::from_euler(EulerRot::YXZ, 0.28 * scan, 0.08 * (phase * 0.8).cos(), 0.0);
            rots[5] = Quat::from_rotation_x(-0.42 + 0.06 * (phase * 0.8).sin());
            rots[6] = Quat::from_rotation_x(-0.55);
            rots[3] = Quat::from_rotation_x(0.05 * scan);
            rots[4] = Quat::from_rotation_x(-0.12);
            (Vec3::new(0.0, 0.006 * (phase * 0.8).sin(), 0.0), rots)
        }
        ProceduralMotionStyle::Idle | ProceduralMotionStyle::BirdAction => {
            let breath = (phase * 0.5).sin();
            let sway = (phase * 0.25).sin();
            rots[0] = Quat::from_rotation_y(0.02 * sway);
            rots[1] = Quat::from_euler(EulerRot::YXZ, 0.018 * sway, 0.012 * breath, 0.0);
            rots[2] = Quat::from_euler(EulerRot::YXZ, 0.06 * sway, 0.025 * breath, 0.0);
            rots[3] = Quat::from_rotation_x(0.04 * breath);
            rots[4] = Quat::from_rotation_x(-0.08 - 0.02 * breath);
            rots[5] = Quat::from_rotation_x(-0.04 * breath);
            rots[6] = Quat::from_rotation_x(-0.08 + 0.02 * breath);
            (Vec3::new(0.0, 0.005 * breath, 0.0), rots)
        }
    }
}

fn apply_human_rig_pose(
    rig: &ProceduralHumanRig,
    style: ProceduralMotionStyle,
    weights: [f32; 3],
    phase: f32,
    transforms_q: &mut Query<&mut Transform>,
) {
    let (hip_offset, joint_rots) = match style {
        ProceduralMotionStyle::Down | ProceduralMotionStyle::Inspect => {
            evaluate_human_joint_pose(style, phase)
        }
        _ => {
            let (off_i, rot_i) = evaluate_human_joint_pose(ProceduralMotionStyle::Idle, phase);
            let (off_w, rot_w) = evaluate_human_joint_pose(ProceduralMotionStyle::Walk, phase);
            let (off_r, rot_r) = evaluate_human_joint_pose(ProceduralMotionStyle::Run, phase);
            let w_sum = (weights[0] + weights[1] + weights[2]).max(1e-4);
            let wi = weights[0] / w_sum;
            let ww = weights[1] / w_sum;
            let wr = weights[2] / w_sum;
            let scale = (rig.height / 1.76).clamp(0.6, 1.4);
            let off = (off_i * wi + off_w * ww + off_r * wr) * scale;
            let mut blended = [Quat::IDENTITY; 11];
            for j in 0..11 {
                let mut acc = rot_i[j] * wi;
                let rw = if acc.dot(rot_w[j]) < 0.0 {
                    -rot_w[j]
                } else {
                    rot_w[j]
                };
                acc += rw * ww;
                let rr = if acc.dot(rot_r[j]) < 0.0 {
                    -rot_r[j]
                } else {
                    rot_r[j]
                };
                acc += rr * wr;
                blended[j] = acc.normalize();
            }
            (off, blended)
        }
    };

    for j in 0..11 {
        if let Ok(mut tf) = transforms_q.get_mut(rig.joints[j]) {
            tf.translation = if j == 0 {
                rig.base_translations[0] + hip_offset
            } else {
                rig.base_translations[j]
            };
            tf.rotation = joint_rots[j];
        }
    }
}

fn extract_wheel_group_key(name: &str) -> Option<(String, bool)> {
    let lower = name.trim().to_ascii_lowercase();
    if lower.contains("_trim_") || lower.contains("_spare_") {
        return None;
    }
    let is_wheel_ns = lower.contains("_wh_") || lower.contains("_fw_") || lower.contains("_rw_");
    if is_wheel_ns {
        for (tok, is_tire) in [
            ("_tire_", true),
            ("_rim_", false),
            ("_spokes_", false),
            ("_disc_", false),
        ] {
            if let Some(pos) = lower.rfind(tok) {
                return Some((lower[..pos].to_owned(), is_tire));
            }
        }
        return None;
    }
    // Single-piece rail wheels (`mine-cart` `_rwh_`) and aircraft landing-gear wheels (`_mwh_`/`_nwh_`).
    if lower.contains("_rwh_") || lower.contains("_mwh_") || lower.contains("_nwh_") {
        return Some((lower, true));
    }
    None
}

fn is_wheel_clip_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("wheel")
        || name.contains("前轮")
        || name.contains("后轮")
        || name.contains("车轮")
}

#[allow(clippy::too_many_arguments)]
fn bind_procedural_vehicle_rig(
    root: Entity,
    descendants: &[Entity],
    model_hint: &str,
    cfg: &mut GltfAnimConfig,
    children_q: &Query<&Children>,
    names_q: &Query<&Name>,
    mesh3d_q: &Query<Option<&Mesh3d>>,
    meshes: Option<&Assets<Mesh>>,
    transforms_q: &Query<&mut Transform>,
    scene_entities_q: &Query<(), With<TwinSceneEntity>>,
) -> bool {
    cfg.procedural_wheels.clear();
    cfg.procedural_rotors.clear();
    cfg.procedural_vessel = None;

    struct WheelPartCandidate {
        entity: Entity,
        is_tire: bool,
        base_translation: Vec3,
        base_rotation: Quat,
        aabb: Option<(Vec3, Vec3)>,
    }
    struct RotorBladeCandidate {
        entity: Entity,
        base_translation: Vec3,
        base_rotation: Quat,
        aabb: Option<(Vec3, Vec3)>,
    }

    let is_rotorcraft = model_hint.contains("heli")
        || model_hint.contains("直升机")
        || model_hint.contains("drone")
        || model_hint.contains("uav")
        || model_hint.contains("evtol")
        || model_hint.contains("无人机");

    let mut wheel_groups: HashMap<String, Vec<WheelPartCandidate>> = HashMap::new();
    let mut main_blades: Vec<RotorBladeCandidate> = Vec::new();
    let mut main_hub_center: Option<Vec3> = None;
    let mut tail_blades: Vec<RotorBladeCandidate> = Vec::new();
    let mut tail_hub_center: Option<Vec3> = None;
    let mut props: Vec<(Entity, Vec3, Quat, Vec3)> = Vec::new();

    for &desc in descendants {
        let Ok(name) = names_q.get(desc) else {
            continue;
        };
        let lower = name.as_str().trim().to_ascii_lowercase();
        let Ok(tf) = transforms_q.get(desc) else {
            continue;
        };
        let aabb = resolve_descendant_mesh_aabb(desc, children_q, mesh3d_q, meshes);

        if let Some((group_key, is_tire)) = extract_wheel_group_key(name.as_str()) {
            wheel_groups
                .entry(group_key)
                .or_default()
                .push(WheelPartCandidate {
                    entity: desc,
                    is_tire,
                    base_translation: tf.translation,
                    base_rotation: tf.rotation,
                    aabb,
                });
            continue;
        }
        if is_rotorcraft
            && lower.contains("_blade_")
            && !lower.contains("blade_edge")
            && !lower.ends_with("_blade")
            && aabb.is_none_or(|(_, half)| half.y <= half.x.max(half.z) * 0.25)
        {
            main_blades.push(RotorBladeCandidate {
                entity: desc,
                base_translation: tf.translation,
                base_rotation: tf.rotation,
                aabb,
            });
            continue;
        }
        if is_rotorcraft && lower.contains("_trb_") {
            tail_blades.push(RotorBladeCandidate {
                entity: desc,
                base_translation: tf.translation,
                base_rotation: tf.rotation,
                aabb,
            });
            continue;
        }
        if is_rotorcraft && lower.contains("_tr_hub_") {
            if let Some((center, _)) = aabb {
                tail_hub_center = Some(center);
            }
            continue;
        }
        if is_rotorcraft && lower.contains("_hub_") && !lower.contains("_tr_hub_") {
            if let Some((center, _)) = aabb {
                main_hub_center = Some(center);
            }
            continue;
        }
        if is_rotorcraft
            && lower.contains("_prop_")
            && let Some((center, _)) = aabb
        {
            props.push((desc, tf.translation, tf.rotation, center));
        }
    }

    for parts in wheel_groups.into_values() {
        let tire_aabb = parts
            .iter()
            .find(|p| p.is_tire && p.aabb.is_some())
            .and_then(|p| p.aabb)
            .or_else(|| parts.iter().find_map(|p| p.aabb));
        let Some((center, half)) = tire_aabb else {
            continue;
        };
        // Reject spare wheels mounted flat on a tailgate (where Z is thin and X ~= Y):
        // rolling road/rail wheels around +X must have axle width (X) narrower than diameter (Y & Z).
        if half.x >= half.y.min(half.z) * 0.95 {
            continue;
        }
        let radius = half.y.max(half.z).clamp(0.12, 1.8);
        for part in parts {
            let pivot = if part.base_translation.length_squared() > 1e-4 {
                Vec3::ZERO
            } else {
                center
            };
            cfg.procedural_wheels.push(ProceduralWheelPart {
                entity: part.entity,
                base_translation: part.base_translation,
                base_rotation: part.base_rotation,
                pivot_local: pivot,
                radius,
                angle_rad: 0.0,
            });
        }
    }

    if !main_blades.is_empty() {
        let hub = main_hub_center.unwrap_or_else(|| {
            let mut sum = Vec3::ZERO;
            let mut count = 0.0_f32;
            for blade in &main_blades {
                if let Some((c, _)) = blade.aabb {
                    sum += c;
                    count += 1.0;
                }
            }
            if count > 0.0 { sum / count } else { Vec3::ZERO }
        });
        for blade in main_blades {
            let pivot = if blade.base_translation.length_squared() > 1e-4 {
                Vec3::ZERO
            } else {
                hub
            };
            cfg.procedural_rotors.push(ProceduralRotorPart {
                entity: blade.entity,
                base_translation: blade.base_translation,
                base_rotation: blade.base_rotation,
                pivot_local: pivot,
                axis: Vec3::Y,
                angular_speed: 22.0,
            });
        }
    }

    if !tail_blades.is_empty() {
        let hub = tail_hub_center.unwrap_or_else(|| {
            let mut sum = Vec3::ZERO;
            let mut count = 0.0_f32;
            for blade in &tail_blades {
                if let Some((c, _)) = blade.aabb {
                    sum += c;
                    count += 1.0;
                }
            }
            if count > 0.0 { sum / count } else { Vec3::ZERO }
        });
        for blade in tail_blades {
            let pivot = if blade.base_translation.length_squared() > 1e-4 {
                Vec3::ZERO
            } else {
                hub
            };
            cfg.procedural_rotors.push(ProceduralRotorPart {
                entity: blade.entity,
                base_translation: blade.base_translation,
                base_rotation: blade.base_rotation,
                pivot_local: pivot,
                axis: Vec3::X,
                angular_speed: 36.0,
            });
        }
    }

    for (idx, (ent, base_t, base_r, center)) in props.into_iter().enumerate() {
        let dir = if idx % 2 == 0 { 1.0 } else { -1.0 };
        let pivot = if base_t.length_squared() > 1e-4 {
            Vec3::ZERO
        } else {
            center
        };
        cfg.procedural_rotors.push(ProceduralRotorPart {
            entity: ent,
            base_translation: base_t,
            base_rotation: base_r,
            pivot_local: pivot,
            axis: Vec3::Y,
            angular_speed: 28.0 * dir,
        });
    }

    if cfg.procedural_wheels.is_empty()
        && cfg.procedural_rotors.is_empty()
        && (model_hint.contains("ship") || model_hint.contains("货轮") || model_hint.contains("船"))
        && let Ok(children) = children_q.get(root)
    {
        let parts: Vec<(Entity, Vec3, Quat)> = children
            .iter()
            .filter(|&c| !scene_entities_q.contains(c))
            .filter_map(|c| {
                transforms_q
                    .get(c)
                    .ok()
                    .map(|tf| (c, tf.translation, tf.rotation))
            })
            .collect();
        if !parts.is_empty() {
            cfg.procedural_vessel = Some(ProceduralVesselSway { parts });
        }
    }

    !cfg.procedural_wheels.is_empty()
        || !cfg.procedural_rotors.is_empty()
        || cfg.procedural_vessel.is_some()
}

/// Resolves glTF clips into an `AnimationGraph` and starts/seeks descendant `AnimationPlayer`s
/// when `WorldInstanceReady` fires for a `GltfModel` entity (`F14.1`, `E6`).
pub fn on_gltf_anim_instance_ready(
    scene_ready: On<WorldInstanceReady>,
    mut params: GltfAnimReadyParams<'_, '_>,
) {
    let root = scene_ready.entity;
    let Ok((mut cfg, pending)) = params.config_q.get_mut(root) else {
        return;
    };
    let Some(gltf_handle) = pending.and_then(|p| p.handle.as_ref()) else {
        return;
    };
    let Some(gltfs) = params.gltf_assets.as_deref() else {
        return;
    };
    let Some(gltf) = gltfs.get(gltf_handle) else {
        return;
    };

    if cfg.subframes && cfg.from_frame == 0.0 && cfg.to_frame == 0.0 {
        cfg.subframes = false;
    } else if cfg.subframes
        && (!cfg.from_frame.is_finite()
            || !cfg.to_frame.is_finite()
            || cfg.to_frame <= cfg.from_frame
            || cfg.from_frame < 0.0)
    {
        if let Some(diag) = params.diagnostics.as_deref_mut() {
            diag.record(
                cfg.slot,
                &cfg.node_id,
                FxDiagnosticCode::GltfAnimInvalidRange,
                format!(
                    "Invalid subframe range {}..{} on glTF '{}'; ignoring subframe clamp",
                    cfg.from_frame, cfg.to_frame, cfg.node_id
                ),
            );
        }
        cfg.subframes = false;
    }

    let mut chosen_clips: Vec<Handle<AnimationClip>> = Vec::new();
    let mut chosen_names: Vec<String> = Vec::new();
    if let Some(target_name) = cfg.active_clip.as_deref().filter(|s| !s.is_empty()) {
        if let Some(h) = gltf.named_animations.get(target_name) {
            chosen_clips.push(h.clone());
            chosen_names.push(target_name.to_owned());
        } else if (!gltf.named_animations.is_empty() || !gltf.animations.is_empty())
            && let Some(diag) = params.diagnostics.as_deref_mut()
        {
            diag.record(
                cfg.slot,
                &cfg.node_id,
                FxDiagnosticCode::GltfAnimMissingClip,
                format!(
                    "Requested glTF clip '{}' missing on '{}'; falling back to available clips",
                    target_name, cfg.node_id
                ),
            );
        }
    }
    if chosen_clips.is_empty() {
        for clip_name in &cfg.clip_names {
            if let Some(h) = gltf.named_animations.get(clip_name.as_str()) {
                chosen_clips.push(h.clone());
                chosen_names.push(clip_name.clone());
            }
        }
    }
    for (name, handle) in &gltf.named_animations {
        if !chosen_clips.contains(handle) {
            chosen_clips.push(handle.clone());
            chosen_names.push(name.to_string());
        }
    }
    if chosen_clips.is_empty() {
        chosen_clips.extend(gltf.animations.iter().cloned());
    }

    if chosen_clips.is_empty() {
        let mut bound_procedural = false;
        let matched_ent = cfg.target_mesh_name.as_deref().and_then(|target_mesh| {
            let mut candidates = vec![root];
            candidates.extend(params.children_q.iter_descendants(root));
            candidates.into_iter().find(|&ent| {
                params.names_q.get(ent).is_ok_and(|name| {
                    name.as_str() == target_mesh || name.as_str().eq_ignore_ascii_case(target_mesh)
                })
            })
        });
        if let Some(ent) = matched_ent {
            let ent_offset = params
                .transforms_q
                .get(ent)
                .map_or(Vec3::ZERO, |t| t.translation);
            // sculta multi-primitive groups keep the node group at origin and store axle
            // offsets on direct primitive children (e.g. `center` -> `center_primitive*` at [0, 5.42, 0.36]).
            let child_targets: Vec<Entity> = if ent_offset.length_squared() <= 1e-4 {
                params
                    .children_q
                    .get(ent)
                    .map(|children| {
                        children
                            .iter()
                            .filter(|c| params.transforms_q.contains(*c))
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            let target_ents = if child_targets.is_empty() {
                vec![ent]
            } else {
                child_targets
            };
            let initial_sec = cfg
                .go_frame
                .or_else(|| cfg.subframes.then_some(cfg.from_frame))
                .unwrap_or(0.0)
                .max(0.0)
                / cfg.fps.max(1.0);
            cfg.procedural_targets.clear();
            cfg.procedural_elapsed_sec = initial_sec;
            cfg.clip_duration_sec = procedural_window_sec(&cfg).0;
            let spin = Quat::from_rotation_z(procedural_angle_from_elapsed(&cfg, initial_sec));
            for target_e in target_ents {
                if let Ok(mut transform) = params.transforms_q.get_mut(target_e) {
                    let base_rot = transform.rotation;
                    cfg.procedural_targets.push((target_e, base_rot));
                    transform.rotation = base_rot * spin;
                }
            }
            if !cfg.procedural_targets.is_empty() {
                bound_procedural = true;
            }
        } else if cfg.target_mesh_name.is_none() {
            let initial_sec = cfg
                .go_frame
                .or_else(|| cfg.subframes.then_some(cfg.from_frame))
                .unwrap_or(0.0)
                .max(0.0)
                / cfg.fps.max(1.0);
            cfg.procedural_idle_parts.clear();
            cfg.procedural_human_rig = None;
            let descendants: Vec<Entity> = params.children_q.iter_descendants(root).collect();
            let has_explicit_limbs = descendants.iter().any(|&d| {
                params.names_q.get(d).is_ok_and(|n| {
                    let norm = n.as_str().trim().to_ascii_lowercase();
                    norm.ends_with("_arm_l")
                        || norm.ends_with("_arm_r")
                        || norm.ends_with("_leg_l")
                        || norm.ends_with("_leg_r")
                })
            });
            let human_body_ent = if has_explicit_limbs {
                None
            } else {
                descendants.iter().copied().find(|&d| {
                    params
                        .names_q
                        .get(d)
                        .is_ok_and(|n| n.as_str() == "Human_Body")
                })
            };

            if let Some(hb_ent) = human_body_ent {
                let rig_parent = params.parents_q.get(hb_ent).map_or(root, ChildOf::parent);
                let mut subtree = vec![hb_ent];
                subtree.extend(params.children_q.iter_descendants(hb_ent));
                let mut mesh_entities: Vec<(Entity, Handle<Mesh>, HumanMeshSkinRole)> = Vec::new();
                for ent in subtree {
                    if let Ok(Some(m3d)) = params.mesh3d_q.get(ent) {
                        let self_name =
                            params.names_q.get(ent).ok().map(Name::as_str).unwrap_or("");
                        let parent_name = params
                            .parents_q
                            .get(ent)
                            .ok()
                            .and_then(|p| params.names_q.get(p.parent()).ok())
                            .map(Name::as_str)
                            .unwrap_or("");
                        let self_role = classify_human_mesh_skin_role(self_name);
                        let role = if self_role != HumanMeshSkinRole::FullBodyDefault {
                            self_role
                        } else {
                            classify_human_mesh_skin_role(parent_name)
                        };
                        mesh_entities.push((ent, m3d.0.clone(), role));
                    }
                }
                if let Some(rig) = try_bind_procedural_human_rig(
                    rig_parent,
                    &mesh_entities,
                    &mut params.commands,
                    params.meshes.as_deref_mut(),
                    params.inverse_bindposes.as_deref_mut(),
                ) {
                    let style = resolve_procedural_motion_style(cfg.active_clip.as_deref());
                    let init_weights = match style {
                        ProceduralMotionStyle::Walk => [0.0, 1.0, 0.0],
                        ProceduralMotionStyle::Run => [0.0, 0.0, 1.0],
                        _ => [1.0, 0.0, 0.0],
                    };
                    cfg.loco_blend_weights = init_weights;
                    cfg.procedural_elapsed_sec = initial_sec;
                    cfg.clip_duration_sec = procedural_window_sec(&cfg).0;
                    let phase = procedural_angle_from_elapsed(&cfg, initial_sec);
                    cfg.gait_phase = phase;
                    apply_human_rig_pose(
                        &rig,
                        style,
                        init_weights,
                        phase,
                        &mut params.transforms_q,
                    );
                    cfg.procedural_human_rig = Some(rig);
                    bound_procedural = true;
                } else if let Ok(mut transform) = params.transforms_q.get_mut(hb_ent) {
                    // Fallback when SkinnedMeshInverseBindposes is unavailable: keep Human_Body
                    // and all child garments/helmet moving as one cohesive unit (zero detachment).
                    let part = ProceduralIdlePart {
                        entity: hb_ent,
                        base_translation: transform.translation,
                        base_rotation: transform.rotation,
                        pivot_local: Vec3::ZERO,
                        kind: ProceduralIdlePartKind::Torso,
                    };
                    let phase = procedural_angle_from_elapsed(&cfg, initial_sec);
                    let style = resolve_procedural_motion_style(cfg.active_clip.as_deref());
                    apply_procedural_idle_pose(&part, style, phase, &mut transform);
                    cfg.procedural_idle_parts.push(part);
                    cfg.procedural_elapsed_sec = initial_sec;
                    cfg.clip_duration_sec = procedural_window_sec(&cfg).0;
                    bound_procedural = true;
                }
            } else {
                for &desc in &descendants {
                    let Ok(name) = params.names_q.get(desc) else {
                        continue;
                    };
                    let Some(kind) = classify_idle_part_name(name.as_str()) else {
                        continue;
                    };
                    let Ok(mut transform) = params.transforms_q.get_mut(desc) else {
                        continue;
                    };
                    let aabb = resolve_descendant_mesh_aabb(
                        desc,
                        &params.children_q,
                        &params.mesh3d_q,
                        params.meshes.as_deref(),
                    );
                    let pivot_local =
                        compute_procedural_idle_pivot(kind, transform.translation, aabb);
                    let part = ProceduralIdlePart {
                        entity: desc,
                        base_translation: transform.translation,
                        base_rotation: transform.rotation,
                        pivot_local,
                        kind,
                    };
                    let phase = procedural_angle_from_elapsed(&cfg, initial_sec);
                    let style = resolve_procedural_motion_style(cfg.active_clip.as_deref());
                    apply_procedural_idle_pose(&part, style, phase, &mut transform);
                    cfg.procedural_idle_parts.push(part);
                }
                if !cfg.procedural_idle_parts.is_empty() {
                    cfg.procedural_elapsed_sec = initial_sec;
                    cfg.clip_duration_sec = procedural_window_sec(&cfg).0;
                    bound_procedural = true;
                } else {
                    let hint = cfg.model_hint.clone();
                    if bind_procedural_vehicle_rig(
                        root,
                        &descendants,
                        &hint,
                        &mut cfg,
                        &params.children_q,
                        &params.names_q,
                        &params.mesh3d_q,
                        params.meshes.as_deref(),
                        &params.transforms_q,
                        &params.scene_entities_q,
                    ) {
                        bound_procedural = true;
                    }
                }
            }
        }
        let expects_clips = !bound_procedural
            && (cfg.playing || cfg.active_clip.is_some() || !cfg.clip_names.is_empty());
        if expects_clips && let Some(diag) = params.diagnostics.as_deref_mut() {
            diag.record(
                cfg.slot,
                &cfg.node_id,
                FxDiagnosticCode::GltfAnimMissingClip,
                format!("No animation clips found in glTF '{}'", cfg.node_id),
            );
        }
        cfg.bound = true;
        return;
    }

    let clip_duration = params
        .clip_assets
        .as_deref()
        .and_then(|clips| chosen_clips.first().and_then(|h| clips.get(h)))
        .map_or(0.0, AnimationClip::duration);

    // Avoid freezing playback if `from_frame` starts past the end of a short glTF clip.
    if cfg.subframes
        && clip_duration > 0.01
        && (cfg.from_frame.max(0.0) / cfg.fps.max(1.0)) >= clip_duration
    {
        cfg.subframes = false;
    }

    // Resolve disjoint concurrent multi-track entries when multiple `animation` child nodes are
    // playing simultaneously (e.g. `水轮机` `涡轮2Action` + `涡轮3Action` or `采油机` sub-tracks).
    // Overlapping tracks (such as master `涡轮1Action` + `涡轮2Action`) are deduplicated in tree
    // order so two active clips never fight over the same bone/node target.
    struct ResolvedConcurrentTrack {
        chosen_idx: usize,
        speed: f32,
        loop_anim: bool,
        subframes: bool,
        from_frame: f32,
        to_frame: f32,
        seek_sec: Option<f32>,
        fps: f32,
    }
    let mut resolved_concurrent: Vec<ResolvedConcurrentTrack> = Vec::new();
    if cfg.tracks.len() > 1 {
        let mut claimed_targets: HashSet<AnimationTargetId> = HashSet::new();
        for track in cfg.tracks.iter().filter(|t| t.playing) {
            let Some(chosen_idx) = chosen_names
                .iter()
                .position(|n| n.eq_ignore_ascii_case(track.clip_name.as_str()))
            else {
                continue;
            };
            if resolved_concurrent
                .iter()
                .any(|r| r.chosen_idx == chosen_idx)
            {
                continue;
            }
            let clip_opt = params
                .clip_assets
                .as_deref()
                .and_then(|clips| chosen_clips.get(chosen_idx).and_then(|h| clips.get(h)));
            if let Some(clip) = clip_opt {
                let targets: Vec<AnimationTargetId> = clip.curves().keys().copied().collect();
                if !targets.is_empty() && targets.iter().any(|id| claimed_targets.contains(id)) {
                    continue;
                }
                claimed_targets.extend(targets);
            } else if !resolved_concurrent.is_empty() {
                continue;
            }
            let tr_duration = clip_opt.map_or(0.0, AnimationClip::duration);
            let mut tr_subframes = track.subframes
                && track.from_frame.is_finite()
                && track.to_frame.is_finite()
                && track.from_frame >= 0.0
                && track.to_frame > track.from_frame;
            if tr_subframes
                && tr_duration > 0.01
                && (track.from_frame.max(0.0) / track.fps.max(1.0)) >= tr_duration
            {
                tr_subframes = false;
            }
            let seek_sec = track
                .go_frame
                .or_else(|| tr_subframes.then_some(track.from_frame))
                .map(|f| f.max(0.0) / track.fps.max(1.0));
            resolved_concurrent.push(ResolvedConcurrentTrack {
                chosen_idx,
                speed: track.speed,
                loop_anim: track.loop_anim,
                subframes: tr_subframes,
                from_frame: track.from_frame,
                to_frame: track.to_frame,
                seek_sec,
                fps: track.fps,
            });
        }
    } else if cfg.tracks.is_empty()
        && chosen_clips.len() > 1
        && chosen_names.len() == chosen_clips.len()
        && chosen_names.iter().all(|name| is_wheel_clip_name(name))
    {
        // Multi-axle vehicle GLBs with disjoint wheel clips (e.g. `hatchback-white.glb`
        // `前轮滚动动画` + `后轮滚动动画`): bind all disjoint wheel tracks concurrently so
        // path-driven playback rolls BOTH front and rear wheels together.
        let mut claimed_targets: HashSet<AnimationTargetId> = HashSet::new();
        for (chosen_idx, clip_h) in chosen_clips.iter().enumerate() {
            let clip_opt = params
                .clip_assets
                .as_deref()
                .and_then(|clips| clips.get(clip_h));
            if let Some(clip) = clip_opt {
                let targets: Vec<AnimationTargetId> = clip.curves().keys().copied().collect();
                if !targets.is_empty() && targets.iter().any(|id| claimed_targets.contains(id)) {
                    continue;
                }
                claimed_targets.extend(targets);
            } else if !resolved_concurrent.is_empty() {
                continue;
            }
            resolved_concurrent.push(ResolvedConcurrentTrack {
                chosen_idx,
                speed: cfg.speed,
                loop_anim: cfg.loop_anim,
                subframes: false,
                from_frame: 0.0,
                to_frame: 0.0,
                seek_sec: None,
                fps: cfg.fps,
            });
        }
    }

    let Some(graphs) = params.graphs.as_deref_mut() else {
        return;
    };
    let (graph, node_indices) = AnimationGraph::from_clips(chosen_clips);
    let graph_handle = graphs.add(graph);
    let primary_node = node_indices[0];

    let mut candidate_entities = vec![root];
    candidate_entities.extend(params.children_q.iter_descendants(root));

    let seek_sec = cfg
        .go_frame
        .or_else(|| cfg.subframes.then_some(cfg.from_frame))
        .map(|f| f.max(0.0) / cfg.fps.max(1.0));

    let mut bound_tracks: Vec<BoundAnimTrack> = Vec::new();
    let use_concurrent = resolved_concurrent.len() > 1;
    if use_concurrent {
        for tr in &resolved_concurrent {
            bound_tracks.push(BoundAnimTrack {
                node_index: node_indices[tr.chosen_idx],
                loop_anim: tr.loop_anim,
                subframes: tr.subframes,
                from_frame: tr.from_frame,
                to_frame: tr.to_frame,
                fps: tr.fps,
            });
        }
    }

    for ent in candidate_entities {
        let Ok(mut player) = params.players_q.get_mut(ent) else {
            continue;
        };
        let mut transitions = AnimationTransitions::new();
        if use_concurrent {
            for (i, tr) in resolved_concurrent.iter().enumerate() {
                let node_idx = node_indices[tr.chosen_idx];
                let active = if i == 0 {
                    transitions.play(&mut player, node_idx, Duration::ZERO)
                } else {
                    player.play(node_idx)
                };
                active.set_speed(tr.speed);
                if tr.loop_anim {
                    active.repeat();
                } else {
                    active.set_repeat(RepeatAnimation::Never);
                }
                if let Some(sec) = tr.seek_sec {
                    active.seek_to(sec);
                }
                if !cfg.playing && cfg.tracks.is_empty() {
                    active.pause();
                }
            }
        } else {
            let active = transitions.play(&mut player, primary_node, Duration::ZERO);
            active.set_speed(cfg.speed);
            if cfg.loop_anim {
                active.repeat();
            } else {
                active.set_repeat(RepeatAnimation::Never);
            }
            if let Some(sec) = seek_sec {
                active.seek_to(sec);
            }
            if !cfg.playing {
                active.pause();
            }
        }
        params
            .commands
            .entity(ent)
            .insert((AnimationGraphHandle(graph_handle.clone()), transitions));
    }

    cfg.graph = Some(graph_handle);
    cfg.node_indices = node_indices;
    cfg.loaded_clip_names = chosen_names;
    cfg.active_node_index = resolved_concurrent.first().map_or(0, |r| r.chosen_idx);
    cfg.active_tracks = bound_tracks;
    cfg.clip_duration_sec = clip_duration;
    cfg.bound = true;
}

/// Enforces subframe looping (`animation-from` .. `animation-to`), procedural rotor spin, and
/// dynamic locomotion clip crossfading (`idle` / `walk` / `run`) for active glTF players.
pub fn step_gltf_subframes(
    time: Option<Res<Time>>,
    mut configs_q: Query<(Entity, &mut GltfAnimConfig)>,
    children_q: Query<&Children>,
    mut players_q: Query<(&mut AnimationPlayer, Option<&mut AnimationTransitions>)>,
    mut transforms_q: Query<&mut Transform>,
) {
    let dt = time
        .as_deref()
        .map_or(1.0 / 60.0, Time::delta_secs)
        .clamp(0.0, 0.25);

    for (root, mut cfg) in &mut configs_q {
        if cfg.bound && cfg.procedural_human_rig.is_some() {
            let style = resolve_procedural_motion_style(cfg.active_clip.as_deref());
            let target_w = match style {
                ProceduralMotionStyle::Walk => [0.0, 1.0, 0.0],
                ProceduralMotionStyle::Run => [0.0, 0.0, 1.0],
                _ => [1.0, 0.0, 0.0],
            };
            let blend_alpha = (dt * 6.5).clamp(0.0, 1.0);
            for i in 0..3 {
                cfg.loco_blend_weights[i] +=
                    (target_w[i] - cfg.loco_blend_weights[i]) * blend_alpha;
            }
            if cfg.playing || cfg.path_driven {
                let cadence = match style {
                    ProceduralMotionStyle::Run => {
                        let spd = cfg.path_locomotion_speed.unwrap_or(3.5).clamp(1.5, 10.0);
                        2.8 * spd.clamp(2.2, 6.0)
                    }
                    ProceduralMotionStyle::Walk => {
                        let spd = cfg.path_locomotion_speed.unwrap_or(1.4).clamp(0.4, 5.0);
                        4.2 * spd.clamp(0.6, 2.8)
                    }
                    _ => 2.2 * cfg.speed.clamp(0.2, 4.0),
                };
                if cfg.playing || cfg.path_locomotion_speed.unwrap_or(0.0) > 1e-4 {
                    cfg.gait_phase =
                        (cfg.gait_phase + dt * cadence).rem_euclid(std::f32::consts::TAU * 8.0);
                }
            }
            if let Some(rig) = cfg.procedural_human_rig.clone() {
                apply_human_rig_pose(
                    &rig,
                    style,
                    cfg.loco_blend_weights,
                    cfg.gait_phase,
                    &mut transforms_q,
                );
            }
        }

        if cfg.bound && !cfg.procedural_wheels.is_empty() {
            let loco_spd = cfg.path_locomotion_speed.unwrap_or(0.0);
            if loco_spd.is_finite() && loco_spd.abs() > 1e-4 {
                for wheel in &mut cfg.procedural_wheels {
                    let r = wheel.radius.max(0.12);
                    wheel.angle_rad =
                        (wheel.angle_rad + (loco_spd * dt) / r).rem_euclid(std::f32::consts::TAU);
                    if let Ok(mut tf) = transforms_q.get_mut(wheel.entity) {
                        let delta_rot = Quat::from_rotation_x(wheel.angle_rad);
                        tf.rotation = wheel.base_rotation * delta_rot;
                        tf.translation = wheel.base_translation
                            + wheel.base_rotation
                                * (wheel.pivot_local - delta_rot * wheel.pivot_local);
                    }
                }
            }
        }

        if cfg.bound && !cfg.procedural_rotors.is_empty() {
            let active_spin = cfg
                .path_locomotion_speed
                .is_some_and(|v| v.is_finite() && v.abs() > 1e-4)
                || cfg.playing;
            if active_spin {
                cfg.rotor_phase += dt;
                let phase = cfg.rotor_phase;
                for rotor in &cfg.procedural_rotors {
                    if let Ok(mut tf) = transforms_q.get_mut(rotor.entity) {
                        let delta_rot = Quat::from_axis_angle(
                            rotor.axis,
                            (phase * rotor.angular_speed).rem_euclid(std::f32::consts::TAU),
                        );
                        tf.rotation = rotor.base_rotation * delta_rot;
                        tf.translation = rotor.base_translation
                            + rotor.base_rotation
                                * (rotor.pivot_local - delta_rot * rotor.pivot_local);
                    }
                }
            }
        }

        if cfg.bound
            && let Some(vessel) = cfg.procedural_vessel.clone()
        {
            let spd = cfg.path_locomotion_speed.unwrap_or(0.0);
            if spd.is_finite() && spd.abs() > 1e-4 {
                cfg.rotor_phase += dt;
                let p = cfg.rotor_phase * (1.2 + spd.min(8.0) * 0.15);
                let heave = 0.035 * p.sin();
                let pitch = 0.018 * (p * 0.85).cos();
                let roll = 0.028 * (p * 0.6).sin();
                let sway_rot = Quat::from_euler(EulerRot::YXZ, 0.0, pitch, roll);
                for &(part_ent, base_t, base_r) in &vessel.parts {
                    if let Ok(mut tf) = transforms_q.get_mut(part_ent) {
                        tf.translation =
                            base_t + Vec3::new(0.0, heave, 0.0) + (sway_rot * base_t - base_t);
                        tf.rotation = sway_rot * base_r;
                    }
                }
            } else {
                // Return vessel cleanly to level trim when paused or unbound from path.
                for &(part_ent, base_t, base_r) in &vessel.parts {
                    if let Ok(mut tf) = transforms_q.get_mut(part_ent) {
                        tf.translation = base_t;
                        tf.rotation = base_r;
                    }
                }
            }
        }

        if cfg.bound
            && (!cfg.procedural_targets.is_empty() || !cfg.procedural_idle_parts.is_empty())
        {
            let (_, min_sec, max_sec) = procedural_window_sec(&cfg);
            let span = (max_sec - min_sec).max(0.001);
            let path_moving = cfg
                .path_locomotion_speed
                .is_some_and(|v| v.is_finite() && v.abs() > 1e-4);
            let eff_speed = if path_moving {
                let loco = cfg.path_locomotion_speed.unwrap_or(1.0).abs();
                (cfg.speed * (0.75 + loco * 0.35)).clamp(0.25, 12.0)
            } else {
                cfg.speed
            };
            if (cfg.playing || path_moving) && eff_speed > 0.0 {
                cfg.procedural_elapsed_sec += dt * eff_speed;
                if cfg.procedural_elapsed_sec < min_sec {
                    cfg.procedural_elapsed_sec = min_sec;
                } else if cfg.procedural_elapsed_sec >= max_sec {
                    if cfg.loop_anim {
                        cfg.procedural_elapsed_sec =
                            min_sec + (cfg.procedural_elapsed_sec - min_sec).rem_euclid(span);
                    } else {
                        cfg.procedural_elapsed_sec = max_sec;
                        cfg.playing = false;
                    }
                }
            }
            let angle = procedural_angle_from_elapsed(&cfg, cfg.procedural_elapsed_sec);
            if !cfg.procedural_targets.is_empty() {
                let spin = Quat::from_rotation_z(angle);
                for &(target_e, base_rot) in &cfg.procedural_targets {
                    if let Ok(mut transform) = transforms_q.get_mut(target_e) {
                        transform.rotation = base_rot * spin;
                    }
                }
            }
            if !cfg.procedural_idle_parts.is_empty() {
                let parts = cfg.procedural_idle_parts.clone();
                let style = if path_moving && cfg.active_clip.is_none() {
                    ProceduralMotionStyle::Walk
                } else {
                    resolve_procedural_motion_style(cfg.active_clip.as_deref())
                };
                for part in &parts {
                    if let Ok(mut transform) = transforms_q.get_mut(part.entity) {
                        apply_procedural_idle_pose(part, style, angle, &mut transform);
                    }
                }
            }
        }

        if !cfg.bound || cfg.node_indices.is_empty() {
            continue;
        }
        let desired_idx = cfg
            .active_clip
            .as_deref()
            .filter(|s| !s.is_empty())
            .and_then(|target| {
                cfg.loaded_clip_names
                    .iter()
                    .position(|n| n.eq_ignore_ascii_case(target))
            });
        let switch_to =
            desired_idx.filter(|&idx| idx != cfg.active_node_index && idx < cfg.node_indices.len());
        let has_concurrent_subframes =
            cfg.active_tracks.len() > 1 && cfg.active_tracks.iter().any(|tr| tr.subframes);
        let needs_path_player_sync = cfg.path_driven;
        if switch_to.is_none()
            && !cfg.subframes
            && !has_concurrent_subframes
            && !needs_path_player_sync
        {
            continue;
        }

        let mut entities = vec![root];
        entities.extend(children_q.iter_descendants(root));

        if needs_path_player_sync && switch_to.is_none() {
            for &ent in &entities {
                let Ok((mut player, _)) = players_q.get_mut(ent) else {
                    continue;
                };
                for (_, active) in player.playing_animations_mut() {
                    if cfg.playing {
                        active.resume();
                        active.set_speed(cfg.speed);
                    } else {
                        active.pause();
                    }
                }
            }
        }

        if let Some(next_idx) = switch_to {
            let next_node = cfg.node_indices[next_idx];
            for &ent in &entities {
                let Ok((mut player, transitions_opt)) = players_q.get_mut(ent) else {
                    continue;
                };
                let active = if let Some(mut trans) = transitions_opt {
                    trans.play(&mut player, next_node, Duration::from_millis(180))
                } else {
                    player.play(next_node)
                };
                active.set_speed(cfg.speed);
                if cfg.loop_anim {
                    active.repeat();
                } else {
                    active.set_repeat(RepeatAnimation::Never);
                }
            }
            cfg.active_node_index = next_idx;
            cfg.active_tracks.clear();
        }

        if cfg.active_tracks.len() > 1 {
            for ent in entities {
                let Ok((mut player, _)) = players_q.get_mut(ent) else {
                    continue;
                };
                for tr in &cfg.active_tracks {
                    if !tr.subframes {
                        continue;
                    }
                    let Some(active) = player.animation_mut(tr.node_index) else {
                        continue;
                    };
                    let fps = tr.fps.max(1.0);
                    let min_sec = tr.from_frame.max(0.0) / fps;
                    let max_sec = tr.to_frame.max(tr.from_frame + 0.01) / fps;
                    let t = active.seek_time();
                    if t < min_sec {
                        active.seek_to(min_sec);
                    } else if t >= max_sec {
                        if tr.loop_anim {
                            active.seek_to(min_sec);
                        } else {
                            active.seek_to(max_sec);
                            active.pause();
                        }
                    }
                }
            }
            continue;
        }

        if !cfg.subframes {
            continue;
        }
        let fps = cfg.fps.max(1.0);
        let min_sec = (cfg.from_frame.max(0.0)) / fps;
        let max_sec = (cfg.to_frame.max(cfg.from_frame + 0.01)) / fps;
        let active_idx = cfg.active_node_index.min(cfg.node_indices.len() - 1);
        let primary = cfg.node_indices[active_idx];

        for ent in entities {
            let Ok((mut player, _)) = players_q.get_mut(ent) else {
                continue;
            };
            let Some(active) = player.animation_mut(primary) else {
                continue;
            };
            let t = active.seek_time();
            if t < min_sec {
                active.seek_to(min_sec);
            } else if t >= max_sec {
                if cfg.loop_anim {
                    active.seek_to(min_sec);
                } else {
                    active.seek_to(max_sec);
                    active.pause();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        GltfAnimConfig, build_gltf_anim_config, on_gltf_anim_instance_ready, step_gltf_subframes,
    };
    use crate::fx::{FxDiagnosticCode, FxDiagnostics};
    use crate::models::gltf_loader::PendingGltfModel;
    use bevy::animation::{
        AnimationClip, AnimationPlayer, AnimationTargetId, animated_field,
        graph::{AnimationGraph, AnimationGraphHandle},
    };
    use bevy::gltf::Gltf;
    use bevy::platform::collections::HashMap;
    use bevy::prelude::*;
    use bevy::world_serialization::{WorldAsset, WorldAssetRoot, WorldSerializationPlugin};
    use digitaltwin_scene::{
        TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
    };

    #[test]
    fn reads_child_animation_piece_props_and_attaches_graph() {
        let mut child = TwinSceneNode {
            id: "anim-piece-1".to_owned(),
            parent_id: Some("gltf-1".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        child.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation".to_owned()),
        );
        child
            .extra_props
            .insert("play-animation".to_owned(), TwinPropValue::Bool(true));
        child
            .extra_props
            .insert("animation-loop".to_owned(), TwinPropValue::Bool(true));
        child
            .extra_props
            .insert("animation-speed".to_owned(), TwinPropValue::Float(2.0));
        child
            .extra_props
            .insert("animation-subframes".to_owned(), TwinPropValue::Bool(true));
        child
            .extra_props
            .insert("animation-from".to_owned(), TwinPropValue::Float(15.0));
        child
            .extra_props
            .insert("animation-to".to_owned(), TwinPropValue::Float(45.0));
        child
            .extra_props
            .insert("animation-go-frame".to_owned(), TwinPropValue::Float(20.0));
        child.extra_props.insert(
            "animation-count-frame".to_owned(),
            TwinPropValue::Float(30.0),
        );
        child.extra_props.insert(
            "animation-name".to_owned(),
            TwinPropValue::Str("Idle".to_owned()),
        );

        let root_node = TwinSceneNode {
            id: "gltf-1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            children: vec!["anim-piece-1".to_owned()],
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "model.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec!["Idle".to_owned()],
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![root_node.clone(), child],
            ..TwinSceneDocument::default()
        };
        let cfg = build_gltf_anim_config(0, &root_node, &doc).expect("config extracted");
        assert!(cfg.playing);
        assert!(cfg.subframes);
        assert_eq!(cfg.from_frame, 15.0);
        assert_eq!(cfg.to_frame, 45.0);
        assert_eq!(cfg.go_frame, Some(20.0));
        assert_eq!(cfg.speed, 2.0);
        assert_eq!(cfg.active_clip.as_deref(), Some("Idle"));

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.register_type::<AnimationPlayer>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let mut clip = AnimationClip::default();
        let target_id = AnimationTargetId::from_name(&Name::new("Bone"));
        clip.add_curve_to_target(
            target_id,
            AnimatableCurve::new(
                animated_field!(Transform::translation),
                AnimatableKeyframeCurve::new([(0.0, Vec3::ZERO), (3.0, Vec3::X)])
                    .expect("valid curve"),
            ),
        );
        let clip_h = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(clip);

        let mut named = HashMap::default();
        named.insert("Idle".into(), clip_h.clone());
        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: vec![clip_h],
            named_animations: named,
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        sub_world.spawn(AnimationPlayer::default());
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));

        let root_e = app
            .world_mut()
            .spawn((
                cfg,
                WorldAssetRoot(world_asset_h),
                Transform::IDENTITY,
                PendingGltfModel {
                    slot: 0,
                    node_id: "gltf-1".to_owned(),
                    model_url: "model.glb".to_owned(),
                    handle: Some(gltf_h),
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: None,
                    visible_mesh_value: true,
                    color_mesh_name: None,
                    color_mesh_value: None,
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: fallback_mat,
                    sub_mesh_overrides: HashMap::new(),
                },
            ))
            .id();

        app.update();
        app.update();
        app.update();

        let bound_cfg = app
            .world()
            .entity(root_e)
            .get::<GltfAnimConfig>()
            .expect("config");
        assert!(bound_cfg.bound);
        assert!(bound_cfg.graph.is_some());

        let children = app
            .world()
            .entity(root_e)
            .get::<Children>()
            .expect("children");
        let player_e = children
            .iter()
            .find(|&c| app.world().entity(c).get::<AnimationPlayer>().is_some())
            .expect("spawned AnimationPlayer descendant");
        assert!(
            app.world()
                .entity(player_e)
                .get::<AnimationGraphHandle>()
                .is_some()
        );
        let player = app
            .world()
            .entity(player_e)
            .get::<AnimationPlayer>()
            .expect("player");
        let active = player
            .animation(bound_cfg.node_indices[0])
            .expect("active animation");
        assert!((active.seek_time() - (20.0 / 30.0)).abs() < 0.05);
    }

    #[test]
    fn emits_e6_diagnostic_for_invalid_subframe_range() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);

        let clip_h = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(AnimationClip::default());
        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: vec![clip_h],
            named_animations: HashMap::default(),
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let sub_world = World::new();
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));

        app.world_mut().spawn((
            GltfAnimConfig {
                slot: 0,
                node_id: "gltf-bad".to_owned(),
                subframes: true,
                from_frame: 50.0,
                to_frame: 10.0,
                ..GltfAnimConfig::default()
            },
            WorldAssetRoot(world_asset_h),
            PendingGltfModel {
                slot: 0,
                node_id: "gltf-bad".to_owned(),
                model_url: "bad.glb".to_owned(),
                handle: Some(gltf_h),
                instantiated: true,
                failed: false,
                show_sub_elements: true,
                visible_mesh_name: None,
                visible_mesh_value: true,
                color_mesh_name: None,
                color_mesh_value: None,
                cast_shadows: true,
                receive_shadows: true,
                opacity: 1.0,
                negative_det: false,
                cull_flipped: false,
                override_material: false,
                is_water_material: false,
                fallback_material: fallback_mat,
                sub_mesh_overrides: HashMap::new(),
            },
        ));
        app.update();
        app.update();
        app.update();

        let diags = app.world().resource::<FxDiagnostics>();
        assert!(
            diags
                .entries
                .iter()
                .any(|d| d.code == FxDiagnosticCode::GltfAnimInvalidRange)
        );
    }

    #[test]
    fn binds_sibling_animation_piece_via_target_node_id_and_nearest_gltf_fallback() {
        let mut gltf_far = TwinSceneNode {
            id: "node-gltf-far".to_owned(),
            name: "FarModel".to_owned(),
            kind: TwinNodeKind::GltfModel,
            position: [20.0, 0.0, 0.0],
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "far.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        gltf_far.extra_props.insert(
            "sourceLayerId".to_owned(),
            TwinPropValue::Str("layer-gltf-far".to_owned()),
        );

        let gltf_near = TwinSceneNode {
            id: "node-gltf-near".to_owned(),
            name: "NearModel".to_owned(),
            kind: TwinNodeKind::GltfModel,
            position: [1.0, 0.0, 0.0],
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "near.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };

        // 1. Explicit targetNodeId (using sourceLayerId) binds to `gltf_far` even when positioned near origin.
        let mut targeted_anim = TwinSceneNode {
            id: "node-anim-targeted".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        targeted_anim.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation".to_owned()),
        );
        targeted_anim.extra_props.insert(
            "targetNodeId".to_owned(),
            TwinPropValue::Str("layer-gltf-far".to_owned()),
        );
        targeted_anim
            .extra_props
            .insert("playAnimation".to_owned(), TwinPropValue::Bool(true));
        targeted_anim
            .extra_props
            .insert("animationLoop".to_owned(), TwinPropValue::Bool(false));
        targeted_anim
            .extra_props
            .insert("animationSpeed".to_owned(), TwinPropValue::Float(2.5));
        targeted_anim
            .extra_props
            .insert("startFrame".to_owned(), TwinPropValue::Int(10));
        targeted_anim
            .extra_props
            .insert("endFrame".to_owned(), TwinPropValue::Int(60));

        // 2. Empty targetNodeId falls back to nearest GltfModel (`gltf_near`).
        let mut fallback_anim = TwinSceneNode {
            id: "node-anim-fallback".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            position: [0.8, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        fallback_anim.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation-player".to_owned()),
        );
        fallback_anim
            .extra_props
            .insert("playAnimation".to_owned(), TwinPropValue::Bool(true));
        fallback_anim
            .extra_props
            .insert("animationSpeed".to_owned(), TwinPropValue::Float(1.75));
        fallback_anim
            .extra_props
            .insert("animationFrom".to_owned(), TwinPropValue::Int(5));
        fallback_anim
            .extra_props
            .insert("animationTo".to_owned(), TwinPropValue::Int(40));

        let doc = TwinSceneDocument {
            nodes: vec![
                gltf_far.clone(),
                gltf_near.clone(),
                targeted_anim,
                fallback_anim,
            ],
            ..TwinSceneDocument::default()
        };

        let far_cfg = build_gltf_anim_config(0, &gltf_far, &doc).expect("far targeted config");
        assert!(far_cfg.playing);
        assert!(!far_cfg.loop_anim);
        assert_eq!(far_cfg.speed, 2.5);
        assert!(far_cfg.subframes);
        assert_eq!(far_cfg.from_frame, 10.0);
        assert_eq!(far_cfg.to_frame, 60.0);

        let near_cfg = build_gltf_anim_config(0, &gltf_near, &doc).expect("near fallback config");
        assert!(near_cfg.playing);
        assert!(near_cfg.loop_anim);
        assert_eq!(near_cfg.speed, 1.75);
        assert!(near_cfg.subframes);
        assert_eq!(near_cfg.from_frame, 5.0);
        assert_eq!(near_cfg.to_frame, 40.0);
    }

    #[test]
    fn rotates_named_center_target_around_z_when_glb_has_no_clips() {
        let mut center_action = TwinSceneNode {
            id: "node-center-action".to_owned(),
            name: "centerAction".to_owned(),
            parent_id: Some("node-turbine-1".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        center_action.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation".to_owned()),
        );
        center_action.extra_props.insert(
            "targetMeshNode".to_owned(),
            TwinPropValue::Str("center".to_owned()),
        );
        center_action
            .extra_props
            .insert("play-animation".to_owned(), TwinPropValue::Bool(true));
        center_action
            .extra_props
            .insert("animation-loop".to_owned(), TwinPropValue::Bool(true));
        center_action
            .extra_props
            .insert("animation-speed".to_owned(), TwinPropValue::Float(6.0));
        center_action
            .extra_props
            .insert("animation-subframes".to_owned(), TwinPropValue::Bool(true));
        center_action
            .extra_props
            .insert("animation-from".to_owned(), TwinPropValue::Float(0.0));
        center_action
            .extra_props
            .insert("animation-to".to_owned(), TwinPropValue::Float(432.0));
        center_action.extra_props.insert(
            "animation-count-frame".to_owned(),
            TwinPropValue::Float(432.0),
        );

        let turbine = TwinSceneNode {
            id: "node-turbine-1".to_owned(),
            name: "风力发电机1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            children: vec!["node-center-action".to_owned()],
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/equipment/wind-turbine.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![turbine.clone(), center_action],
            ..TwinSceneDocument::default()
        };
        let cfg = build_gltf_anim_config(0, &turbine, &doc).expect("procedural turbine config");
        assert_eq!(cfg.target_mesh_name.as_deref(), Some("center"));
        assert_eq!(cfg.count_frame, 432.0);
        assert_eq!(cfg.fps, 30.0);

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.register_type::<Name>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: HashMap::default(),
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        let center_sub = sub_world
            .spawn((Name::new("center"), Transform::IDENTITY))
            .id();
        sub_world.spawn((
            ChildOf(center_sub),
            Name::new("center_primitive0"),
            Transform::from_xyz(0.0, 5.42, 0.36),
        ));
        sub_world.spawn((
            ChildOf(center_sub),
            Name::new("center_primitive1"),
            Transform::from_xyz(0.0, 5.42, 0.36),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));

        let root_e = app
            .world_mut()
            .spawn((
                cfg,
                WorldAssetRoot(world_asset_h),
                Transform::IDENTITY,
                PendingGltfModel {
                    slot: 0,
                    node_id: "node-turbine-1".to_owned(),
                    model_url: "/kits/modellib/glb/equipment/wind-turbine.glb".to_owned(),
                    handle: Some(gltf_h),
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: None,
                    visible_mesh_value: true,
                    color_mesh_name: None,
                    color_mesh_value: None,
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: fallback_mat,
                    sub_mesh_overrides: HashMap::new(),
                },
            ))
            .id();

        app.update();
        app.update();
        app.update();

        let bound_cfg = app
            .world()
            .entity(root_e)
            .get::<GltfAnimConfig>()
            .expect("bound config");
        assert!(bound_cfg.bound);
        assert_eq!(bound_cfg.procedural_targets.len(), 2);
        let diag = app.world().resource::<FxDiagnostics>();
        assert!(
            diag.entries.is_empty(),
            "procedural rotor fallback must not emit GltfAnimMissingClip diagnostics"
        );
        for &(target_e, _) in &bound_cfg.procedural_targets {
            let target_tf = app.world().entity(target_e).get::<Transform>().expect("tf");
            assert!((target_tf.translation.y - 5.42).abs() < 1e-4);
            assert!((target_tf.translation.z - 0.36).abs() < 1e-4);
            assert!(target_tf.rotation != Quat::IDENTITY);
        }
    }

    #[test]
    fn animates_articulated_people_animals_idle_parts_from_action_config() {
        let mut op_node = TwinSceneNode {
            id: "piece-operator-1".to_owned(),
            name: "操作员1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/people-animals/operator.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        op_node.extra_props.insert(
            "configSchema".to_owned(),
            TwinPropValue::Str("people-animals-animated".to_owned()),
        );

        let mut action_child = TwinSceneNode {
            id: "action-operator".to_owned(),
            parent_id: Some("piece-operator-1".to_owned()),
            name: "operatorAction".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        action_child.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation".to_owned()),
        );
        action_child
            .extra_props
            .insert("play-animation".to_owned(), TwinPropValue::Bool(true));
        action_child.extra_props.insert(
            "animation-count-frame".to_owned(),
            TwinPropValue::Float(120.0),
        );
        action_child
            .extra_props
            .insert("animation-go-frame".to_owned(), TwinPropValue::Float(30.0));

        let doc = TwinSceneDocument {
            nodes: vec![op_node.clone(), action_child],
            ..TwinSceneDocument::default()
        };
        let cfg = build_gltf_anim_config(0, &op_node, &doc).expect("people-animals config");
        assert_eq!(cfg.target_mesh_name, None);
        assert_eq!(cfg.count_frame, 120.0);

        let mut paused_cfg = cfg.clone();
        paused_cfg.playing = false;

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.register_type::<Name>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Mesh3d>();
        app.init_asset::<Mesh>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: HashMap::default(),
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let arm_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(0.16, 0.56, 0.16));

        let build_subworld = || {
            let mut sub_world = World::new();
            sub_world.spawn((Name::new("操作员_head"), Transform::IDENTITY));
            sub_world.spawn((Name::new("操作员_torso"), Transform::IDENTITY));
            let arm_l = sub_world
                .spawn((Name::new("操作员_arm_l"), Transform::IDENTITY))
                .id();
            sub_world.spawn((
                ChildOf(arm_l),
                Name::new("操作员_arm_l_primitive0"),
                Mesh3d(arm_mesh.clone()),
                Transform::IDENTITY,
            ));
            sub_world.spawn((Name::new("操作员_arm_r"), Transform::IDENTITY));
            sub_world.spawn((Name::new("鹰_wing_l"), Transform::IDENTITY));
            sub_world.spawn((Name::new("锦鲤_tail"), Transform::IDENTITY));
            sub_world
        };
        let playing_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(build_subworld()));
        let paused_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(build_subworld()));

        let spawn_pending = |node_id: &str| PendingGltfModel {
            slot: 0,
            node_id: node_id.to_owned(),
            model_url: "/kits/modellib/glb/people-animals/operator.glb".to_owned(),
            handle: Some(gltf_h.clone()),
            instantiated: true,
            failed: false,
            show_sub_elements: true,
            visible_mesh_name: None,
            visible_mesh_value: true,
            color_mesh_name: None,
            color_mesh_value: None,
            cast_shadows: true,
            receive_shadows: true,
            opacity: 1.0,
            negative_det: false,
            cull_flipped: false,
            override_material: false,
            is_water_material: false,
            fallback_material: fallback_mat.clone(),
            sub_mesh_overrides: HashMap::new(),
        };

        let playing_root = app
            .world_mut()
            .spawn((
                cfg,
                WorldAssetRoot(playing_asset),
                Transform::IDENTITY,
                spawn_pending("piece-operator-1"),
            ))
            .id();
        let paused_root = app
            .world_mut()
            .spawn((
                paused_cfg,
                WorldAssetRoot(paused_asset),
                Transform::IDENTITY,
                spawn_pending("piece-operator-paused"),
            ))
            .id();

        app.update();
        app.update();
        app.update();

        let diag = app.world().resource::<FxDiagnostics>();
        assert!(
            diag.entries.is_empty(),
            "people-animals procedural idle must not emit GltfAnimMissingClip diagnostics"
        );
        let playing_cfg = app
            .world()
            .entity(playing_root)
            .get::<GltfAnimConfig>()
            .expect("playing cfg");
        assert!(playing_cfg.bound);
        assert_eq!(playing_cfg.procedural_idle_parts.len(), 6);
        let arm_part = playing_cfg
            .procedural_idle_parts
            .iter()
            .find(|p| p.kind == super::ProceduralIdlePartKind::ArmLeft)
            .expect("ArmLeft part");
        assert!(arm_part.pivot_local.y > 0.1);
        let elapsed_t1 = playing_cfg.procedural_elapsed_sec;

        let paused_cfg_after = app
            .world()
            .entity(paused_root)
            .get::<GltfAnimConfig>()
            .expect("paused cfg");
        let paused_elapsed_1 = paused_cfg_after.procedural_elapsed_sec;
        let paused_arm_rot_1 = app
            .world()
            .entity(
                paused_cfg_after
                    .procedural_idle_parts
                    .iter()
                    .find(|p| p.kind == super::ProceduralIdlePartKind::ArmLeft)
                    .expect("paused arm")
                    .entity,
            )
            .get::<Transform>()
            .expect("paused arm tf")
            .rotation;

        app.update();
        app.update();

        let playing_cfg_2 = app
            .world()
            .entity(playing_root)
            .get::<GltfAnimConfig>()
            .expect("playing cfg after step");
        assert!(playing_cfg_2.procedural_elapsed_sec > elapsed_t1);

        let paused_cfg_2 = app
            .world()
            .entity(paused_root)
            .get::<GltfAnimConfig>()
            .expect("paused cfg after step");
        assert_eq!(paused_cfg_2.procedural_elapsed_sec, paused_elapsed_1);
        let paused_arm_rot_2 = app
            .world()
            .entity(
                paused_cfg_2
                    .procedural_idle_parts
                    .iter()
                    .find(|p| p.kind == super::ProceduralIdlePartKind::ArmLeft)
                    .expect("paused arm")
                    .entity,
            )
            .get::<Transform>()
            .expect("paused arm tf")
            .rotation;
        assert_eq!(paused_arm_rot_2, paused_arm_rot_1);
    }

    #[test]
    fn multi_clip_picks_first_active_in_tree_order_and_static_has_none() {
        let make_clip = |id: &str, name: &str, play: bool| {
            let mut n = TwinSceneNode {
                id: id.to_owned(),
                name: name.to_owned(),
                parent_id: Some("actor-1".to_owned()),
                kind: TwinNodeKind::TransformGroup,
                ..TwinSceneNode::default()
            };
            n.extra_props.insert(
                "kitPieceType".to_owned(),
                TwinPropValue::Str("animation".to_owned()),
            );
            n.extra_props
                .insert("play-animation".to_owned(), TwinPropValue::Bool(play));
            n.extra_props.insert(
                "animation-name".to_owned(),
                TwinPropValue::Str(name.to_owned()),
            );
            n
        };

        let actor = TwinSceneNode {
            id: "actor-1".to_owned(),
            name: "西装男1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            children: vec![
                "clip-idle".to_owned(),
                "clip-walk".to_owned(),
                "clip-run".to_owned(),
            ],
            ..TwinSceneNode::default()
        };

        // 1. idle=false, walk=true, run=true -> picks first active (`walk`) in tree order.
        let doc_walk = TwinSceneDocument {
            nodes: vec![
                actor.clone(),
                make_clip("clip-idle", "idle", false),
                make_clip("clip-walk", "walk", true),
                make_clip("clip-run", "run", true),
            ],
            ..TwinSceneDocument::default()
        };
        let cfg_walk = build_gltf_anim_config(0, &actor, &doc_walk).expect("cfg_walk");
        assert_eq!(cfg_walk.active_clip.as_deref(), Some("walk"));
        assert!(cfg_walk.playing);
        assert_eq!(cfg_walk.clip_names, vec!["idle", "walk", "run"]);

        // 2. All paused -> falls back to first clip (`idle`) with `playing = false`.
        let doc_paused = TwinSceneDocument {
            nodes: vec![
                actor.clone(),
                make_clip("clip-idle", "idle", false),
                make_clip("clip-walk", "walk", false),
            ],
            ..TwinSceneDocument::default()
        };
        let cfg_paused = build_gltf_anim_config(0, &actor, &doc_paused).expect("cfg_paused");
        assert_eq!(cfg_paused.active_clip.as_deref(), Some("idle"));
        assert!(!cfg_paused.playing);

        // 3. Static 0-clip species (`goldfish`) returns None -> zero procedural motion.
        let goldfish = TwinSceneNode {
            id: "goldfish-1".to_owned(),
            name: "金鱼1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        let doc_static = TwinSceneDocument {
            nodes: vec![goldfish.clone()],
            ..TwinSceneDocument::default()
        };
        assert!(
            build_gltf_anim_config(0, &goldfish, &doc_static).is_none(),
            "static animals with 0 动画 nodes must have no GltfAnimConfig"
        );
    }

    #[test]
    fn procedural_motion_styles_vary_by_clip_name_and_flap_bird_wings() {
        let base_part = |kind: super::ProceduralIdlePartKind| super::ProceduralIdlePart {
            entity: Entity::PLACEHOLDER,
            base_translation: Vec3::ZERO,
            base_rotation: Quat::IDENTITY,
            pivot_local: Vec3::ZERO,
            kind,
        };
        let leg = base_part(super::ProceduralIdlePartKind::LegLeft);
        let torso = base_part(super::ProceduralIdlePartKind::Torso);
        let wing = base_part(super::ProceduralIdlePartKind::WingLeft);

        let mut tf_walk = Transform::IDENTITY;
        let mut tf_run = Transform::IDENTITY;
        super::apply_procedural_idle_pose(
            &leg,
            super::ProceduralMotionStyle::Walk,
            0.35,
            &mut tf_walk,
        );
        super::apply_procedural_idle_pose(
            &leg,
            super::ProceduralMotionStyle::Run,
            0.35,
            &mut tf_run,
        );
        assert_ne!(tf_walk.rotation, tf_run.rotation);

        let mut tf_down = Transform::IDENTITY;
        let mut tf_idle = Transform::IDENTITY;
        super::apply_procedural_idle_pose(
            &torso,
            super::ProceduralMotionStyle::Down,
            0.25,
            &mut tf_down,
        );
        super::apply_procedural_idle_pose(
            &torso,
            super::ProceduralMotionStyle::Idle,
            0.25,
            &mut tf_idle,
        );
        assert!(
            tf_down.translation.y < tf_idle.translation.y,
            "down crouch should lower torso Y relative to idle"
        );

        let mut tf_bird = Transform::IDENTITY;
        super::apply_procedural_idle_pose(
            &wing,
            super::ProceduralMotionStyle::BirdAction,
            0.2,
            &mut tf_bird,
        );
        assert!(
            tf_bird.rotation.to_euler(EulerRot::XYZ).2.abs() > 0.25,
            "Action clip on bird should drive wing Z flap"
        );
    }

    #[test]
    fn multi_track_plays_disjoint_secondary_clips_concurrently_and_avoids_overlap() {
        let make_anim_node = |id: &str, name: &str, play: bool, speed: f32, from: f32, to: f32| {
            let mut n = TwinSceneNode {
                id: id.to_owned(),
                name: name.to_owned(),
                parent_id: Some("turbine-1".to_owned()),
                kind: TwinNodeKind::TransformGroup,
                visible: true,
                ..TwinSceneNode::default()
            };
            n.extra_props.insert(
                "kitPieceType".to_owned(),
                TwinPropValue::Str("animation".to_owned()),
            );
            n.extra_props.insert(
                "animation-name".to_owned(),
                TwinPropValue::Str(name.to_owned()),
            );
            n.extra_props
                .insert("play-animation".to_owned(), TwinPropValue::Bool(play));
            n.extra_props
                .insert("animation-loop".to_owned(), TwinPropValue::Bool(true));
            n.extra_props.insert(
                "animation-speed".to_owned(),
                TwinPropValue::Float(f64::from(speed)),
            );
            n.extra_props
                .insert("animation-subframes".to_owned(), TwinPropValue::Bool(true));
            n.extra_props.insert(
                "animation-from".to_owned(),
                TwinPropValue::Float(f64::from(from)),
            );
            n.extra_props.insert(
                "animation-to".to_owned(),
                TwinPropValue::Float(f64::from(to)),
            );
            n.extra_props.insert(
                "animation-count-frame".to_owned(),
                TwinPropValue::Float(150.0),
            );
            n
        };

        let make_clip = |targets: &[&str]| {
            let mut clip = AnimationClip::default();
            for &t in targets {
                clip.add_curve_to_target(
                    AnimationTargetId::from_name(&Name::new(t.to_owned())),
                    AnimatableCurve::new(
                        animated_field!(Transform::translation),
                        AnimatableKeyframeCurve::new([(0.0, Vec3::ZERO), (5.0, Vec3::Y)])
                            .expect("valid curve"),
                    ),
                );
            }
            clip
        };

        let run_case = |play_master: bool| {
            let a1 = make_anim_node("a1", "涡轮1Action", play_master, 1.0, 0.0, 150.0);
            let a2 = make_anim_node("a2", "涡轮2Action", true, 2.0, 15.0, 90.0);
            let a3 = make_anim_node("a3", "涡轮3Action", true, 0.5, 30.0, 120.0);
            let root_node = TwinSceneNode {
                id: "turbine-1".to_owned(),
                kind: TwinNodeKind::GltfModel,
                children: vec!["a1".to_owned(), "a2".to_owned(), "a3".to_owned()],
                payload: Some(TwinNodePayload::GltfModel {
                    model_url: "/kits/modellib/glb/industrial-kit/hydro-turbine.glb".to_owned(),
                    show_sub_elements: true,
                    clipping_enabled: false,
                    clipping_normal: [0.0, 1.0, 0.0],
                    clipping_distance: 0.0,
                    animation_clips: vec![
                        "涡轮1Action".to_owned(),
                        "涡轮2Action".to_owned(),
                        "涡轮3Action".to_owned(),
                    ],
                    active_clip: None,
                }),
                ..TwinSceneNode::default()
            };
            let doc = TwinSceneDocument {
                nodes: vec![root_node.clone(), a1, a2, a3],
                ..TwinSceneDocument::default()
            };
            let cfg = build_gltf_anim_config(0, &root_node, &doc).expect("config extracted");
            assert_eq!(cfg.tracks.len(), 3);

            let mut app = App::new();
            app.add_plugins((
                MinimalPlugins,
                AssetPlugin::default(),
                TransformPlugin,
                WorldSerializationPlugin,
            ));
            app.register_type::<AnimationPlayer>();
            app.init_asset::<AnimationClip>();
            app.init_asset::<AnimationGraph>();
            app.init_asset::<Gltf>();
            app.init_asset::<StandardMaterial>();
            app.init_resource::<FxDiagnostics>();
            app.add_observer(on_gltf_anim_instance_ready);
            app.add_systems(Update, step_gltf_subframes);

            let c1 = app
                .world_mut()
                .resource_mut::<Assets<AnimationClip>>()
                .add(make_clip(&["涡轮1", "涡轮2", "涡轮3"]));
            let c2 = app
                .world_mut()
                .resource_mut::<Assets<AnimationClip>>()
                .add(make_clip(&["涡轮2"]));
            let c3 = app
                .world_mut()
                .resource_mut::<Assets<AnimationClip>>()
                .add(make_clip(&["涡轮3"]));
            let mut named = HashMap::default();
            named.insert("涡轮1Action".into(), c1.clone());
            named.insert("涡轮2Action".into(), c2.clone());
            named.insert("涡轮3Action".into(), c3.clone());
            let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
                scenes: Vec::new(),
                named_scenes: HashMap::default(),
                meshes: Vec::new(),
                named_meshes: HashMap::default(),
                materials: Vec::new(),
                named_materials: HashMap::default(),
                nodes: Vec::new(),
                named_nodes: HashMap::default(),
                skins: Vec::new(),
                named_skins: HashMap::default(),
                default_scene: None,
                animations: vec![c1, c2, c3],
                named_animations: named,
                source: None,
            });
            let fallback_mat = app
                .world_mut()
                .resource_mut::<Assets<StandardMaterial>>()
                .add(StandardMaterial::default());
            let mut sub_world = World::new();
            sub_world.spawn(AnimationPlayer::default());
            let world_asset_h = app
                .world_mut()
                .resource_mut::<Assets<WorldAsset>>()
                .add(WorldAsset::new(sub_world));
            let root_e = app
                .world_mut()
                .spawn((
                    cfg,
                    WorldAssetRoot(world_asset_h),
                    Transform::IDENTITY,
                    PendingGltfModel {
                        slot: 0,
                        node_id: "turbine-1".to_owned(),
                        model_url: "/kits/modellib/glb/industrial-kit/hydro-turbine.glb".to_owned(),
                        handle: Some(gltf_h),
                        instantiated: true,
                        failed: false,
                        show_sub_elements: true,
                        visible_mesh_name: None,
                        visible_mesh_value: true,
                        color_mesh_name: None,
                        color_mesh_value: None,
                        cast_shadows: true,
                        receive_shadows: true,
                        opacity: 1.0,
                        negative_det: false,
                        cull_flipped: false,
                        override_material: false,
                        is_water_material: false,
                        fallback_material: fallback_mat,
                        sub_mesh_overrides: HashMap::new(),
                    },
                ))
                .id();
            app.update();
            app.update();
            app.update();

            let bound_cfg = app
                .world()
                .entity(root_e)
                .get::<GltfAnimConfig>()
                .expect("config")
                .clone();
            let children = app
                .world()
                .entity(root_e)
                .get::<Children>()
                .expect("children");
            let player_e = children
                .iter()
                .find(|&c| app.world().entity(c).get::<AnimationPlayer>().is_some())
                .expect("AnimationPlayer");
            let player = app
                .world()
                .entity(player_e)
                .get::<AnimationPlayer>()
                .expect("player");
            let active_pairs: Vec<(String, f32, f32)> = bound_cfg
                .loaded_clip_names
                .iter()
                .enumerate()
                .filter_map(|(idx, name)| {
                    let node_idx = *bound_cfg.node_indices.get(idx)?;
                    let anim = player.animation(node_idx)?;
                    Some((name.clone(), anim.speed(), anim.seek_time()))
                })
                .collect();
            (bound_cfg.active_tracks.len(), active_pairs)
        };

        // Case 1: Master `涡轮1Action` + secondary tracks all enabled -> only master runs (no overlap)
        let (tracks_all, active_all) = run_case(true);
        assert_eq!(
            tracks_all, 0,
            "overlapping secondary clips must not double-blend"
        );
        assert_eq!(active_all.len(), 1);
        assert_eq!(active_all[0].0, "涡轮1Action");

        // Case 2: Master disabled + `涡轮2Action` & `涡轮3Action` enabled -> BOTH play concurrently!
        let (tracks_split, active_split) = run_case(false);
        assert_eq!(
            tracks_split, 2,
            "disjoint secondary clips must bind concurrently"
        );
        assert_eq!(active_split.len(), 2);
        let t2 = active_split
            .iter()
            .find(|(n, _, _)| n == "涡轮2Action")
            .expect("涡轮2Action playing");
        let t3 = active_split
            .iter()
            .find(|(n, _, _)| n == "涡轮3Action")
            .expect("涡轮3Action playing");
        assert!((t2.1 - 2.0).abs() < 1e-4, "涡轮2Action speed must be 2.0");
        assert!((t3.1 - 0.5).abs() < 1e-4, "涡轮3Action speed must be 0.5");
        assert!(
            (t2.2 - 0.5).abs() < 0.05,
            "涡轮2Action seek must start at frame 15 (0.5s)"
        );
        assert!(
            (t3.2 - 1.0).abs() < 0.05,
            "涡轮3Action seek must start at frame 30 (1.0s)"
        );
    }

    #[test]
    fn hidden_animation_children_pause_playback_even_when_play_animation_is_true() {
        let make_anim_node = |id: &str, name: &str, visible: bool| {
            let mut n = TwinSceneNode {
                id: id.to_owned(),
                name: name.to_owned(),
                parent_id: Some("turbine-1".to_owned()),
                kind: TwinNodeKind::TransformGroup,
                visible,
                ..TwinSceneNode::default()
            };
            n.extra_props.insert(
                "kitPieceType".to_owned(),
                TwinPropValue::Str("animation".to_owned()),
            );
            n.extra_props.insert(
                "animation-name".to_owned(),
                TwinPropValue::Str(name.to_owned()),
            );
            n.extra_props
                .insert("play-animation".to_owned(), TwinPropValue::Bool(true));
            n.extra_props
                .insert("animation-loop".to_owned(), TwinPropValue::Bool(true));
            n
        };

        let make_clip = |targets: &[&str]| {
            let mut clip = AnimationClip::default();
            for &t in targets {
                clip.add_curve_to_target(
                    AnimationTargetId::from_name(&Name::new(t.to_owned())),
                    AnimatableCurve::new(
                        animated_field!(Transform::translation),
                        AnimatableKeyframeCurve::new([(0.0, Vec3::ZERO), (5.0, Vec3::Y)])
                            .expect("valid curve"),
                    ),
                );
            }
            clip
        };

        let root_node = TwinSceneNode {
            id: "turbine-1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            children: vec!["a1".to_owned(), "a2".to_owned(), "a3".to_owned()],
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/industrial-kit/hydro-turbine.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec![
                    "涡轮1Action".to_owned(),
                    "涡轮2Action".to_owned(),
                    "涡轮3Action".to_owned(),
                ],
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };

        // Case 1: All 3 animation children hidden (`visible: false`) while `play-animation: true`
        let doc_all_hidden = TwinSceneDocument {
            nodes: vec![
                root_node.clone(),
                make_anim_node("a1", "涡轮1Action", false),
                make_anim_node("a2", "涡轮2Action", false),
                make_anim_node("a3", "涡轮3Action", false),
            ],
            ..TwinSceneDocument::default()
        };
        let cfg_hidden =
            build_gltf_anim_config(0, &root_node, &doc_all_hidden).expect("config extracted");
        assert!(
            !cfg_hidden.playing,
            "all hidden animation children must yield cfg.playing == false"
        );
        assert!(
            cfg_hidden.tracks.iter().all(|tr| !tr.playing),
            "every hidden track must have playing == false"
        );

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.register_type::<AnimationPlayer>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let c1 = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(make_clip(&["涡轮1", "涡轮2", "涡轮3"]));
        let c2 = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(make_clip(&["涡轮2"]));
        let c3 = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(make_clip(&["涡轮3"]));
        let mut named = HashMap::default();
        named.insert("涡轮1Action".into(), c1.clone());
        named.insert("涡轮2Action".into(), c2.clone());
        named.insert("涡轮3Action".into(), c3.clone());
        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: vec![c1, c2, c3],
            named_animations: named,
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mut sub_world = World::new();
        sub_world.spawn(AnimationPlayer::default());
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        let root_e = app
            .world_mut()
            .spawn((
                cfg_hidden,
                WorldAssetRoot(world_asset_h),
                Transform::IDENTITY,
                PendingGltfModel {
                    slot: 0,
                    node_id: "turbine-1".to_owned(),
                    model_url: "/kits/modellib/glb/industrial-kit/hydro-turbine.glb".to_owned(),
                    handle: Some(gltf_h),
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: None,
                    visible_mesh_value: true,
                    color_mesh_name: None,
                    color_mesh_value: None,
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: fallback_mat,
                    sub_mesh_overrides: HashMap::new(),
                },
            ))
            .id();
        app.update();
        app.update();
        app.update();

        let bound_cfg = app
            .world()
            .entity(root_e)
            .get::<GltfAnimConfig>()
            .expect("config");
        let children = app
            .world()
            .entity(root_e)
            .get::<Children>()
            .expect("children");
        let player_e = children
            .iter()
            .find(|&c| app.world().entity(c).get::<AnimationPlayer>().is_some())
            .expect("AnimationPlayer");
        let player = app
            .world()
            .entity(player_e)
            .get::<AnimationPlayer>()
            .expect("player");
        let primary_anim = player
            .animation(bound_cfg.node_indices[0])
            .expect("primary animation bound");
        assert!(
            primary_anim.is_paused(),
            "AnimationPlayer must be paused when all animation children are hidden"
        );

        // Case 2: Only master `涡轮1Action` hidden -> `涡轮2Action` & `涡轮3Action` still play
        let doc_partial_hidden = TwinSceneDocument {
            nodes: vec![
                root_node.clone(),
                make_anim_node("a1", "涡轮1Action", false),
                make_anim_node("a2", "涡轮2Action", true),
                make_anim_node("a3", "涡轮3Action", true),
            ],
            ..TwinSceneDocument::default()
        };
        let cfg_partial =
            build_gltf_anim_config(0, &root_node, &doc_partial_hidden).expect("partial config");
        assert!(cfg_partial.playing);
        assert_eq!(cfg_partial.active_clip.as_deref(), Some("涡轮2Action"));
        assert!(!cfg_partial.tracks[0].playing);
        assert!(cfg_partial.tracks[1].playing);
        assert!(cfg_partial.tracks[2].playing);
    }

    #[test]
    fn unified_human_body_binds_11_joint_skinned_rig_without_detaching_helmet_or_torso() {
        use bevy::mesh::skinning::{SkinnedMesh, SkinnedMeshInverseBindposes};

        let op_node = TwinSceneNode {
            id: "piece-op-hd".to_owned(),
            name: "操作员1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/people-animals/operator.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![op_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mut cfg = build_gltf_anim_config(0, &op_node, &doc).expect("operator anim config");
        cfg.playing = true;
        cfg.active_clip = Some("walk".to_owned());
        cfg.path_driven = true;
        cfg.path_locomotion_speed = Some(1.6);

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.register_type::<Name>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Mesh3d>();
        app.init_asset::<Mesh>();
        app.init_asset::<SkinnedMeshInverseBindposes>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: HashMap::default(),
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mk_box_mesh = |world: &mut World, center: Vec3, half: Vec3| -> Handle<Mesh> {
            let mut m: Mesh = Cuboid::new(half.x * 2.0, half.y * 2.0, half.z * 2.0).into();
            m.translate_by(center);
            world.resource_mut::<Assets<Mesh>>().add(m)
        };
        let body_mesh = mk_box_mesh(
            app.world_mut(),
            Vec3::new(0.0, 0.90, 0.0),
            Vec3::new(0.24, 0.85, 0.12),
        );
        let helmet_mesh = mk_box_mesh(
            app.world_mut(),
            Vec3::new(0.0, 1.72, 0.0),
            Vec3::new(0.11, 0.07, 0.12),
        );
        let torso_mesh = mk_box_mesh(
            app.world_mut(),
            Vec3::new(0.0, 1.18, 0.0),
            Vec3::new(0.20, 0.30, 0.11),
        );

        let mut sub_world = World::new();
        let wrapper = sub_world
            .spawn((Name::new("工人_Body"), Transform::IDENTITY))
            .id();
        let hb = sub_world
            .spawn((
                ChildOf(wrapper),
                Name::new("Human_Body"),
                Transform::IDENTITY,
            ))
            .id();
        sub_world.spawn((ChildOf(hb), Mesh3d(body_mesh.clone()), Transform::IDENTITY));
        let helmet = sub_world
            .spawn((ChildOf(hb), Name::new("操作员_helmet"), Transform::IDENTITY))
            .id();
        sub_world.spawn((
            ChildOf(helmet),
            Mesh3d(helmet_mesh.clone()),
            Transform::IDENTITY,
        ));
        let torso = sub_world
            .spawn((ChildOf(hb), Name::new("操作员_torso"), Transform::IDENTITY))
            .id();
        sub_world.spawn((
            ChildOf(torso),
            Mesh3d(torso_mesh.clone()),
            Transform::IDENTITY,
        ));

        let world_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        let root_e = app
            .world_mut()
            .spawn((
                cfg,
                WorldAssetRoot(world_asset),
                Transform::IDENTITY,
                PendingGltfModel {
                    slot: 0,
                    node_id: "piece-op-hd".to_owned(),
                    model_url: "/kits/modellib/glb/people-animals/operator.glb".to_owned(),
                    handle: Some(gltf_h),
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: None,
                    visible_mesh_value: true,
                    color_mesh_name: None,
                    color_mesh_value: None,
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: fallback_mat,
                    sub_mesh_overrides: HashMap::new(),
                },
            ))
            .id();

        app.update();
        app.update();
        app.update();

        let (thigh_l, shin_l, thigh_r) = {
            let bound_cfg = app.world().entity(root_e).get::<GltfAnimConfig>().unwrap();
            assert!(bound_cfg.bound);
            assert!(
                bound_cfg.procedural_idle_parts.is_empty(),
                "unified Human_Body must NOT bind legacy detached helmet/torso idle parts"
            );
            let rig = bound_cfg
                .procedural_human_rig
                .as_ref()
                .expect("must bind 11-joint GPU SkinnedMesh rig");
            assert_eq!(rig.joints.len(), 11);
            (rig.joints[7], rig.joints[8], rig.joints[9])
        };
        for h in [&body_mesh, &helmet_mesh, &torso_mesh] {
            let m = app.world().resource::<Assets<Mesh>>().get(h).unwrap();
            assert!(m.attribute(Mesh::ATTRIBUTE_JOINT_INDEX).is_some());
            assert!(m.attribute(Mesh::ATTRIBUTE_JOINT_WEIGHT).is_some());
        }
        let skinned_count = app
            .world_mut()
            .query::<&SkinnedMesh>()
            .iter(app.world())
            .count();
        assert_eq!(
            skinned_count, 3,
            "all 3 human meshes must receive SkinnedMesh"
        );

        // Advance gait phase and verify thigh/knee/arm joints articulate with valid anatomical signs
        app.world_mut()
            .entity_mut(root_e)
            .get_mut::<GltfAnimConfig>()
            .unwrap()
            .gait_phase = 1.2;
        app.update();
        let tl_rot = app
            .world()
            .entity(thigh_l)
            .get::<Transform>()
            .unwrap()
            .rotation;
        let sl_rot = app
            .world()
            .entity(shin_l)
            .get::<Transform>()
            .unwrap()
            .rotation;
        let tr_rot = app
            .world()
            .entity(thigh_r)
            .get::<Transform>()
            .unwrap()
            .rotation;
        assert!(
            tl_rot.angle_between(tr_rot) > 0.3,
            "walk gait must swing left & right thighs in opposite directions"
        );
        // Knee flexion bends backward (+X rotation -> positive x component of quat)
        assert!(
            sl_rot.x >= 0.0,
            "knee must flex backward (+X), never hyperextend forward, got {sl_rot:?}"
        );
        // Role-based skinning prevents hip/backpack arm bleed AND hand/sleeve thigh bleed
        assert_eq!(
            super::classify_human_mesh_skin_role("操作员_pants.002"),
            super::HumanMeshSkinRole::LowerOrAccessory
        );
        assert_eq!(
            super::classify_human_mesh_skin_role("女学生_backpack.002"),
            super::HumanMeshSkinRole::LowerOrAccessory
        );
        assert_eq!(
            super::classify_human_mesh_skin_role("操作员_torso.002"),
            super::HumanMeshSkinRole::UpperGarment
        );
        assert_eq!(
            super::classify_human_mesh_skin_role("female_v006lowresUV.001"),
            super::HumanMeshSkinRole::SkinOrGlove
        );
        let (hip_idx, hip_w) = super::compute_human_skin_weights_for_role(
            [0.18, 0.90, 0.0],
            0.0,
            1.76,
            super::HumanMeshSkinRole::LowerOrAccessory,
        );
        for (&j, &w) in hip_idx.iter().zip(hip_w.iter()) {
            assert!(
                !(matches!(j, 3..=6) && w > 0.0),
                "pants/belt vertex must never bind to arm joints, got idx={hip_idx:?} w={hip_w:?}"
            );
        }
        let (hand_idx, hand_w) = super::compute_human_skin_weights_for_role(
            [0.17, 0.72, 0.0],
            0.0,
            1.76,
            super::HumanMeshSkinRole::SkinOrGlove,
        );
        assert!(
            hand_idx[0] == 4 && hand_w[0] > 0.99,
            "hanging hand/thumb vertex on SkinOrGlove must bind 100% to ForearmL, got idx={hand_idx:?} w={hand_w:?}"
        );
        let (cuff_idx, cuff_w) = super::compute_human_skin_weights_for_role(
            [0.16, 0.87, 0.0],
            0.0,
            1.76,
            super::HumanMeshSkinRole::UpperGarment,
        );
        for (&j, &w) in cuff_idx.iter().zip(cuff_w.iter()) {
            assert!(
                !(matches!(j, 7..=10) && w > 0.0),
                "UpperGarment hem/cuff must never bind to Thigh/Shin, got idx={cuff_idx:?} w={cuff_w:?}"
            );
        }
    }

    #[test]
    fn vehicle_wheels_and_rotors_bind_and_spin_only_when_moving_along_path() {
        let car_node = TwinSceneNode {
            id: "car-1".to_owned(),
            name: "黑色轿车1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/vehicles/sedan-black.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![car_node.clone()],
            ..TwinSceneDocument::default()
        };
        let cfg = build_gltf_anim_config(0, &car_node, &doc)
            .expect("vehicles must auto-attach GltfAnimConfig even without clip children");
        assert!(
            !cfg.playing,
            "stationary vehicle must not spin wheels before path movement"
        );

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            std::time::Duration::from_millis(100),
        ));
        app.register_type::<Name>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Mesh3d>();
        app.init_asset::<Mesh>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: HashMap::default(),
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mut tire_m: Mesh = Cuboid::new(0.2, 0.6, 0.6).into();
        tire_m.translate_by(Vec3::new(0.7, 0.3, 1.2));
        let tire_h = app.world_mut().resource_mut::<Assets<Mesh>>().add(tire_m);
        let mut rim_m: Mesh = Cuboid::new(0.18, 0.34, 0.34).into();
        rim_m.translate_by(Vec3::new(0.7, 0.3, 1.2));
        let rim_h = app.world_mut().resource_mut::<Assets<Mesh>>().add(rim_m);
        let trim_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(0.02, 0.02, 1.5));

        let mut sub_world = World::new();
        let tire_n = sub_world
            .spawn((
                Name::new("SM_veh_sedan-black_wh_+1_-1.4_tire_56"),
                Transform::IDENTITY,
            ))
            .id();
        sub_world.spawn((ChildOf(tire_n), Mesh3d(tire_h), Transform::IDENTITY));
        let rim_n = sub_world
            .spawn((
                Name::new("SM_veh_sedan-black_wh_+1_-1.4_rim_57"),
                Transform::IDENTITY,
            ))
            .id();
        sub_world.spawn((ChildOf(rim_n), Mesh3d(rim_h), Transform::IDENTITY));
        let trim_n = sub_world
            .spawn((
                Name::new("SM_veh_sedan-black_belt_trim_+1_22"),
                Transform::IDENTITY,
            ))
            .id();
        sub_world.spawn((ChildOf(trim_n), Mesh3d(trim_h), Transform::IDENTITY));

        let world_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        let root_e = app
            .world_mut()
            .spawn((
                cfg,
                WorldAssetRoot(world_asset),
                Transform::IDENTITY,
                PendingGltfModel {
                    slot: 0,
                    node_id: "car-1".to_owned(),
                    model_url: "/kits/modellib/glb/vehicles/sedan-black.glb".to_owned(),
                    handle: Some(gltf_h),
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: None,
                    visible_mesh_value: true,
                    color_mesh_name: None,
                    color_mesh_value: None,
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: fallback_mat,
                    sub_mesh_overrides: HashMap::new(),
                },
            ))
            .id();

        app.update();
        app.update();
        app.update();

        let bound_cfg = app.world().entity(root_e).get::<GltfAnimConfig>().unwrap();
        assert_eq!(
            bound_cfg.procedural_wheels.len(),
            2,
            "must bind tire + rim and exclude belt_trim"
        );
        assert!(
            bound_cfg
                .procedural_wheels
                .iter()
                .all(|w| w.angle_rad.abs() < 1e-6),
            "stationary car wheels must remain at angle 0"
        );

        // Drive via PathAnimation speed = 6.0 m/s
        app.world_mut()
            .entity_mut(root_e)
            .get_mut::<GltfAnimConfig>()
            .unwrap()
            .path_locomotion_speed = Some(6.0);
        app.world_mut()
            .resource_mut::<Time>()
            .advance_by(std::time::Duration::from_millis(100));
        app.update();
        let after_cfg = app.world().entity(root_e).get::<GltfAnimConfig>().unwrap();
        assert!(
            after_cfg
                .procedural_wheels
                .iter()
                .all(|w| w.angle_rad > 0.5),
            "moving car wheels must roll proportionally to path speed"
        );
    }

    #[test]
    fn bulldozer_blade_and_suv_spare_never_spin_while_heli_tail_rotor_ship_hull_and_hatchback_axles_work()
     {
        // 1. Skin role checks for suit-man shirt cuffs and female-student narrow blouse sleeves
        assert_eq!(
            super::classify_human_mesh_skin_role("西装男_shirt"),
            super::HumanMeshSkinRole::ShirtOrCuff
        );
        assert_eq!(
            super::classify_human_mesh_skin_role("女学生_blouse.002"),
            super::HumanMeshSkinRole::UpperGarmentNarrow
        );
        let (cuff_idx, cuff_w) = super::compute_human_skin_weights_for_role(
            [0.145, 0.85, 0.0],
            0.0,
            1.784,
            super::HumanMeshSkinRole::ShirtOrCuff,
        );
        assert!(
            cuff_idx[0] == 4 && cuff_w[0] > 0.99,
            "suit-man inner shirt cuff at ax=0.143 must bind 100% to ForearmL, got idx={cuff_idx:?} w={cuff_w:?}"
        );
        let (collar_idx, collar_w) = super::compute_human_skin_weights_for_role(
            [0.05, 1.35, 0.0],
            0.0,
            1.784,
            super::HumanMeshSkinRole::ShirtOrCuff,
        );
        assert!(
            collar_idx
                .iter()
                .zip(collar_w.iter())
                .all(|(&j, &w)| !(matches!(j, 3..=6) && w > 0.0)),
            "suit-man shirt collar must never bind to arms, got idx={collar_idx:?} w={collar_w:?}"
        );
        let (blouse_idx, blouse_w) = super::compute_human_skin_weights_for_role(
            [0.185, 1.00, 0.0],
            0.0,
            1.684,
            super::HumanMeshSkinRole::UpperGarmentNarrow,
        );
        assert!(
            blouse_idx
                .iter()
                .zip(blouse_w.iter())
                .any(|(&j, &w)| matches!(j, 3 | 4) && w > 0.9),
            "female-student sleeve at x=0.185 must track left arm cleanly, got idx={blouse_idx:?} w={blouse_w:?}"
        );
        let (blouse_waist_idx, blouse_waist_w) = super::compute_human_skin_weights_for_role(
            [0.145, 0.85, 0.0],
            0.0,
            1.684,
            super::HumanMeshSkinRole::UpperGarmentNarrow,
        );
        assert!(
            blouse_waist_idx
                .iter()
                .zip(blouse_waist_w.iter())
                .all(|(&j, &w)| !(matches!(j, 3..=6) && w > 0.0)),
            "female-student blouse waist at x=0.145 must never bind to arms, got idx={blouse_waist_idx:?} w={blouse_waist_w:?}"
        );

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            std::time::Duration::from_millis(100),
        ));
        app.register_type::<Name>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Mesh3d>();
        app.register_type::<AnimationPlayer>();
        app.init_asset::<Mesh>();
        app.init_asset::<AnimationClip>();
        app.init_asset::<AnimationGraph>();
        app.init_asset::<Gltf>();
        app.init_asset::<StandardMaterial>();
        app.init_resource::<FxDiagnostics>();
        app.add_observer(on_gltf_anim_instance_ready);
        app.add_systems(Update, step_gltf_subframes);

        let empty_gltf = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: HashMap::default(),
            source: None,
        });
        let fallback_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mk_mesh = |world: &mut World, size: Vec3, center: Vec3| {
            let mut m: Mesh = Cuboid::new(size.x, size.y, size.z).into();
            m.translate_by(center);
            world.resource_mut::<Assets<Mesh>>().add(m)
        };
        let mk_pending = |id: &str, url: &str, gltf_h: Handle<Gltf>| PendingGltfModel {
            slot: 0,
            node_id: id.to_owned(),
            model_url: url.to_owned(),
            handle: Some(gltf_h),
            instantiated: true,
            failed: false,
            show_sub_elements: true,
            visible_mesh_name: None,
            visible_mesh_value: true,
            color_mesh_name: None,
            color_mesh_value: None,
            cast_shadows: true,
            receive_shadows: true,
            opacity: 1.0,
            negative_det: false,
            cull_flipped: false,
            override_material: false,
            is_water_material: false,
            fallback_material: fallback_mat.clone(),
            sub_mesh_overrides: HashMap::new(),
        };

        // 2. Bulldozer blade (`_blade_98`) must NEVER spin as a helicopter rotor
        let dozer_blade_m = mk_mesh(
            app.world_mut(),
            Vec3::new(2.38, 0.90, 0.34),
            Vec3::new(0.0, 0.49, 1.64),
        );
        let mut dozer_world = World::new();
        let db = dozer_world
            .spawn((
                Name::new("SM_veh_bulldozer-heavy_blade_98"),
                Transform::IDENTITY,
            ))
            .id();
        dozer_world.spawn((ChildOf(db), Mesh3d(dozer_blade_m), Transform::IDENTITY));
        let dozer_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(dozer_world));
        let dozer_e = app
            .world_mut()
            .spawn((
                GltfAnimConfig {
                    node_id: "dozer".to_owned(),
                    playing: false,
                    model_hint: "/kits/modellib/glb/vehicles/bulldozer-heavy.glb".to_owned(),
                    ..GltfAnimConfig::default()
                },
                WorldAssetRoot(dozer_asset),
                Transform::IDENTITY,
                mk_pending(
                    "dozer",
                    "/kits/modellib/glb/vehicles/bulldozer-heavy.glb",
                    empty_gltf.clone(),
                ),
            ))
            .id();

        // 3. SUV tailgate spare tire (`_spare_wh_tire_46`) must NEVER spin, while road wheel + mine-cart `_rwh_` DO spin
        let spare_m = mk_mesh(
            app.world_mut(),
            Vec3::new(0.55, 0.55, 0.19),
            Vec3::new(0.0, 0.78, -1.90),
        );
        let road_m = mk_mesh(
            app.world_mut(),
            Vec3::new(0.19, 0.63, 0.63),
            Vec3::new(0.71, 0.33, 1.21),
        );
        let rwh_m = mk_mesh(
            app.world_mut(),
            Vec3::new(0.09, 0.33, 0.33),
            Vec3::new(0.44, 0.27, 0.59),
        );
        let mut suv_world = World::new();
        let sp_n = suv_world
            .spawn((
                Name::new("SM_veh_suv-green_spare_wh_tire_46"),
                Transform::IDENTITY,
            ))
            .id();
        suv_world.spawn((ChildOf(sp_n), Mesh3d(spare_m), Transform::IDENTITY));
        let rw_n = suv_world
            .spawn((
                Name::new("SM_veh_suv-green_wh_+1_-1.5_tire_65"),
                Transform::IDENTITY,
            ))
            .id();
        suv_world.spawn((ChildOf(rw_n), Mesh3d(road_m), Transform::IDENTITY));
        let mc_n = suv_world
            .spawn((
                Name::new("SM_veh_mine-cart_rwh_+0.48_-0.64_33"),
                Transform::IDENTITY,
            ))
            .id();
        suv_world.spawn((ChildOf(mc_n), Mesh3d(rwh_m), Transform::IDENTITY));
        let suv_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(suv_world));
        let suv_e = app
            .world_mut()
            .spawn((
                GltfAnimConfig {
                    node_id: "suv".to_owned(),
                    playing: false,
                    model_hint: "/kits/modellib/glb/vehicles/suv-green.glb".to_owned(),
                    ..GltfAnimConfig::default()
                },
                WorldAssetRoot(suv_asset),
                Transform::IDENTITY,
                mk_pending(
                    "suv",
                    "/kits/modellib/glb/vehicles/suv-green.glb",
                    empty_gltf.clone(),
                ),
            ))
            .id();

        // 4. Helicopter main blades (Y) + tail rotor blades `_trb_` (X) around hubs
        let mblade_m = mk_mesh(
            app.world_mut(),
            Vec3::new(1.41, 0.01, 0.57),
            Vec3::new(0.69, 1.08, 0.07),
        );
        let mhub_m = mk_mesh(
            app.world_mut(),
            Vec3::new(0.24, 0.05, 0.24),
            Vec3::new(0.0, 1.08, 0.32),
        );
        let trb_m = mk_mesh(
            app.world_mut(),
            Vec3::new(0.01, 0.08, 0.24),
            Vec3::new(0.08, 0.91, -1.60),
        );
        let trhub_m = mk_mesh(
            app.world_mut(),
            Vec3::new(0.07, 0.05, 0.05),
            Vec3::new(0.06, 0.89, -1.49),
        );
        let mut heli_world = World::new();
        let hb = heli_world
            .spawn((
                Name::new("SM_veh_heli-police_blade_0_17"),
                Transform::IDENTITY,
            ))
            .id();
        heli_world.spawn((ChildOf(hb), Mesh3d(mblade_m), Transform::IDENTITY));
        let hh = heli_world
            .spawn((Name::new("SM_veh_heli-police_hub_16"), Transform::IDENTITY))
            .id();
        heli_world.spawn((ChildOf(hh), Mesh3d(mhub_m), Transform::IDENTITY));
        let tb = heli_world
            .spawn((
                Name::new("SM_veh_heli-police_trb_0_11"),
                Transform::IDENTITY,
            ))
            .id();
        heli_world.spawn((ChildOf(tb), Mesh3d(trb_m), Transform::IDENTITY));
        let th = heli_world
            .spawn((
                Name::new("SM_veh_heli-police_tr_hub_10"),
                Transform::IDENTITY,
            ))
            .id();
        heli_world.spawn((ChildOf(th), Mesh3d(trhub_m), Transform::IDENTITY));
        let heli_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(heli_world));
        let heli_e = app
            .world_mut()
            .spawn((
                GltfAnimConfig {
                    node_id: "heli".to_owned(),
                    playing: false,
                    model_hint: "/kits/modellib/glb/vehicles/heli-police.glb".to_owned(),
                    ..GltfAnimConfig::default()
                },
                WorldAssetRoot(heli_asset),
                Transform::IDENTITY,
                mk_pending(
                    "heli",
                    "/kits/modellib/glb/vehicles/heli-police.glb",
                    empty_gltf.clone(),
                ),
            ))
            .id();

        // 5. Multi-root ship (`ship.glb`) sways ALL direct hull children coherently and levels out when stopped
        let mut ship_world = World::new();
        ship_world.spawn((Name::new("SM_veh_ship_bridge_5"), Transform::IDENTITY));
        ship_world.spawn((Name::new("SM_veh_ship_lower_hull_1"), Transform::IDENTITY));
        ship_world.spawn((Name::new("SM_veh_ship_upper_hull_2"), Transform::IDENTITY));
        let ship_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(ship_world));
        let ship_e = app
            .world_mut()
            .spawn((
                GltfAnimConfig {
                    node_id: "ship".to_owned(),
                    playing: false,
                    model_hint: "/kits/modellib/glb/vehicles/ship.glb".to_owned(),
                    ..GltfAnimConfig::default()
                },
                WorldAssetRoot(ship_asset),
                Transform::IDENTITY,
                mk_pending("ship", "/kits/modellib/glb/vehicles/ship.glb", empty_gltf),
            ))
            .id();

        // 6. Legacy `hatchback-white.glb` binds BOTH `前轮滚动动画` and `后轮滚动动画` concurrently (paused initially)
        let mk_wheel_clip = |target_name: &str| {
            let mut clip = AnimationClip::default();
            clip.add_curve_to_target(
                AnimationTargetId::from_name(&Name::new(target_name.to_owned())),
                AnimatableCurve::new(
                    animated_field!(Transform::translation),
                    AnimatableKeyframeCurve::new([(0.0, Vec3::ZERO), (1.0, Vec3::Y)]).unwrap(),
                ),
            );
            clip
        };
        let fw_clip = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(mk_wheel_clip("前轮"));
        let rw_clip = app
            .world_mut()
            .resource_mut::<Assets<AnimationClip>>()
            .add(mk_wheel_clip("后轮"));
        let mut hb_named = HashMap::default();
        hb_named.insert("前轮滚动动画".into(), fw_clip.clone());
        hb_named.insert("后轮滚动动画".into(), rw_clip.clone());
        let hb_gltf = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: HashMap::default(),
            meshes: Vec::new(),
            named_meshes: HashMap::default(),
            materials: Vec::new(),
            named_materials: HashMap::default(),
            nodes: Vec::new(),
            named_nodes: HashMap::default(),
            skins: Vec::new(),
            named_skins: HashMap::default(),
            default_scene: None,
            animations: vec![fw_clip, rw_clip],
            named_animations: hb_named,
            source: None,
        });
        let mut hb_world = World::new();
        hb_world.spawn(AnimationPlayer::default());
        let hb_asset = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(hb_world));
        let hb_e = app
            .world_mut()
            .spawn((
                GltfAnimConfig {
                    node_id: "hb".to_owned(),
                    playing: false,
                    model_hint: "/kits/modellib/glb/vehicles/hatchback-white.glb".to_owned(),
                    ..GltfAnimConfig::default()
                },
                WorldAssetRoot(hb_asset),
                Transform::IDENTITY,
                mk_pending(
                    "hb",
                    "/kits/modellib/glb/vehicles/hatchback-white.glb",
                    hb_gltf,
                ),
            ))
            .id();

        app.update();
        app.update();
        app.update();

        assert!(
            app.world()
                .entity(dozer_e)
                .get::<GltfAnimConfig>()
                .unwrap()
                .procedural_rotors
                .is_empty(),
            "bulldozer front shovel blade must NOT spin like a helicopter rotor"
        );
        assert_eq!(
            app.world()
                .entity(suv_e)
                .get::<GltfAnimConfig>()
                .unwrap()
                .procedural_wheels
                .len(),
            2,
            "must exclude tailgate spare wheel and include road wheel + rail wheel"
        );
        let heli_rotors = &app
            .world()
            .entity(heli_e)
            .get::<GltfAnimConfig>()
            .unwrap()
            .procedural_rotors;
        assert_eq!(
            heli_rotors.len(),
            2,
            "helicopter must bind main blade (Y) + tail blade (X)"
        );
        assert!(heli_rotors.iter().any(|r| r.axis == Vec3::Y));
        assert!(heli_rotors.iter().any(|r| r.axis == Vec3::X));

        let ship_parts = app
            .world()
            .entity(ship_e)
            .get::<GltfAnimConfig>()
            .unwrap()
            .procedural_vessel
            .as_ref()
            .expect("ship vessel sway")
            .parts
            .clone();
        assert_eq!(
            ship_parts.len(),
            3,
            "ship must bind ALL 3 root hull children coherently"
        );
        // Drive ship then stop -> all 3 children sway together, then level back to identity
        app.world_mut()
            .entity_mut(ship_e)
            .get_mut::<GltfAnimConfig>()
            .unwrap()
            .path_locomotion_speed = Some(4.0);
        app.update();
        let r0 = app
            .world()
            .entity(ship_parts[0].0)
            .get::<Transform>()
            .unwrap()
            .rotation;
        let r1 = app
            .world()
            .entity(ship_parts[1].0)
            .get::<Transform>()
            .unwrap()
            .rotation;
        let r2 = app
            .world()
            .entity(ship_parts[2].0)
            .get::<Transform>()
            .unwrap()
            .rotation;
        assert_ne!(r0, Quat::IDENTITY);
        assert_eq!(r0, r1);
        assert_eq!(r1, r2);
        app.world_mut()
            .entity_mut(ship_e)
            .get_mut::<GltfAnimConfig>()
            .unwrap()
            .path_locomotion_speed = Some(0.0);
        app.update();
        assert_eq!(
            app.world()
                .entity(ship_parts[0].0)
                .get::<Transform>()
                .unwrap()
                .rotation,
            Quat::IDENTITY,
            "stopped ship must return cleanly to level trim"
        );

        let hb_cfg = app.world().entity(hb_e).get::<GltfAnimConfig>().unwrap();
        assert_eq!(
            hb_cfg.active_tracks.len(),
            2,
            "hatchback-white must bind BOTH front and rear wheel clips concurrently"
        );
        let hb_children = app.world().entity(hb_e).get::<Children>().unwrap();
        let hb_player_e = hb_children
            .iter()
            .find(|&c| app.world().entity(c).get::<AnimationPlayer>().is_some())
            .expect("hatchback AnimationPlayer");
        let hb_player = app
            .world()
            .entity(hb_player_e)
            .get::<AnimationPlayer>()
            .unwrap();
        assert_eq!(hb_player.playing_animations().count(), 2);
        assert!(
            hb_player.playing_animations().all(|(_, a)| a.is_paused()),
            "stationary hatchback-white must keep BOTH wheel clips paused until path drives it"
        );
    }

    #[test]
    fn fused_long_sleeve_garments_split_and_cap_cleanly_without_armpit_bridges() {
        use super::{
            HumanMeshSkinRole, compute_human_skin_weights_for_role_override,
            split_fused_garment_sleeves,
        };
        use bevy::mesh::{Indices, PrimitiveTopology, VertexAttributeValues};

        // Synthetic fused long-sleeve jacket/blouse mirroring `西装男_torso` / `女学生_blouse`:
        // torso side vertices at X=0.14, sleeve vertices at X=0.22 spanning Y=0.85..1.38 with a
        // welded bridge quad at waist height Y=0.95..1.05.
        let mut long_sleeve = Mesh::new(PrimitiveTopology::TriangleList, default());
        long_sleeve.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![
                [0.14_f32, 0.95, 0.04], // 0: torso front-bottom
                [0.14, 1.05, 0.04],     // 1: torso front-top
                [0.22, 0.95, 0.04],     // 2: sleeve front-bottom
                [0.22, 1.05, 0.04],     // 3: sleeve front-top
                [0.14, 1.36, 0.04],     // 4: shoulder torso
                [0.22, 1.36, 0.04],     // 5: shoulder sleeve
            ],
        );
        long_sleeve.insert_attribute(Mesh::ATTRIBUTE_NORMAL, vec![[0.0_f32, 0.0, 1.0]; 6]);
        long_sleeve.insert_attribute(Mesh::ATTRIBUTE_UV_0, vec![[0.5_f32, 0.5]; 6]);
        long_sleeve.insert_indices(Indices::U16(vec![
            0, 2, 1, // welded waist bridge tri 1
            1, 2, 3, // welded waist bridge tri 2
            1, 3, 4, // upper arm-to-shoulder tri
            3, 5, 4, // shoulder cap tri (above armpit_y = 0.72 * 1.76 = 1.267)
        ]));

        let forced = split_fused_garment_sleeves(
            &mut long_sleeve,
            0.0,
            1.76,
            HumanMeshSkinRole::UpperGarment,
        )
        .expect("long-sleeve fused garment must split bridge triangles");

        let pos = match long_sleeve.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(v)) => v.clone(),
            _ => panic!("positions"),
        };
        let norm = match long_sleeve.attribute(Mesh::ATTRIBUTE_NORMAL) {
            Some(VertexAttributeValues::Float32x3(v)) => v.clone(),
            _ => panic!("normals"),
        };
        let uv = match long_sleeve.attribute(Mesh::ATTRIBUTE_UV_0) {
            Some(VertexAttributeValues::Float32x2(v)) => v.clone(),
            _ => panic!("uvs"),
        };
        assert_eq!(
            pos.len(),
            norm.len(),
            "normal buffer length must stay synced"
        );
        assert_eq!(pos.len(), uv.len(), "uv buffer length must stay synced");
        assert_eq!(
            pos.len(),
            forced.len(),
            "forced_arm override length must match vertices"
        );
        assert!(pos.len() > 6, "cap clone vertices must be appended");

        // Verify ZERO triangles below armpit_y mix a torso vertex (forced=false) with a sleeve vertex (forced=true).
        let armpit_y = 0.72 * 1.76;
        let idx: Vec<usize> = match long_sleeve.indices().unwrap() {
            Indices::U16(v) => v.iter().map(|&i| i as usize).collect(),
            Indices::U32(v) => v.iter().map(|&i| i as usize).collect(),
        };
        for tri in idx.as_chunks::<3>().0 {
            let avg_y = (pos[tri[0]][1] + pos[tri[1]][1] + pos[tri[2]][1]) / 3.0;
            if avg_y < armpit_y {
                let arm_flags: Vec<bool> = tri
                    .iter()
                    .map(|&v| {
                        let (j_idx, j_w) = compute_human_skin_weights_for_role_override(
                            pos[v],
                            0.0,
                            1.76,
                            HumanMeshSkinRole::UpperGarment,
                            forced[v],
                        );
                        let arm_sum: f32 = j_idx
                            .iter()
                            .zip(j_w.iter())
                            .filter(|&(&j, _)| matches!(j, 3..=6))
                            .map(|(_, &w)| w)
                            .sum();
                        assert!(
                            arm_sum < 1e-4 || arm_sum > 1.0 - 1e-4,
                            "detached garment vertex below armpit must be purely torso or purely sleeve, got {arm_sum}"
                        );
                        arm_sum > 0.5
                    })
                    .collect();
                assert!(
                    arm_flags.iter().all(|&f| f == arm_flags[0]),
                    "NO triangle below armpit may bridge torso and sleeve (prevents bat-wing stretching)"
                );
            }
        }

        // Short-sleeve t-shirt (`男学生_tee`, sleeves stay above 0.60 * h = 1.056) must NOT be split.
        let mut short_sleeve = Mesh::new(PrimitiveTopology::TriangleList, default());
        short_sleeve.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![[0.14_f32, 1.18, 0.0], [0.22, 1.18, 0.0], [0.18, 1.36, 0.0]],
        );
        short_sleeve.insert_indices(Indices::U16(vec![0, 1, 2]));
        assert!(
            split_fused_garment_sleeves(
                &mut short_sleeve,
                0.0,
                1.76,
                HumanMeshSkinRole::UpperGarment,
            )
            .is_none(),
            "short-sleeve tees must remain untouched"
        );
    }
}
