//! glTF animation playback (`F14.1`, `P13`, `E6`).
//!
//! Binds `AnimationGraph::from_clips`, `AnimationGraphHandle`, speed/loop/subframes,
//! `go-frame` seeking, and child `kitPieceType == "animation"` nodes on `GltfModel`
//! entities when Bevy fires `On<WorldInstanceReady>`.

use std::collections::HashSet;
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
    prelude::*,
    world_serialization::WorldInstanceReady,
};
use digitaltwin_scene::{
    TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
};

use crate::models::gltf_loader::PendingGltfModel;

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

/// Builds a [`GltfAnimConfig`] from a `GltfModel` node and any child or targeted/nearest
/// `kitPieceType == "animation"` node (`F14.1`, `P13`), returning `None` only if the node has
/// no animation configuration at all.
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
    meshes: Option<Res<'w, Assets<Mesh>>>,
    transforms_q: Query<'w, 's, &'static mut Transform>,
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
            let descendants: Vec<Entity> = params.children_q.iter_descendants(root).collect();
            for desc in descendants {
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
                let pivot_local = compute_procedural_idle_pivot(kind, transform.translation, aabb);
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
        if cfg.bound
            && (!cfg.procedural_targets.is_empty() || !cfg.procedural_idle_parts.is_empty())
        {
            let (_, min_sec, max_sec) = procedural_window_sec(&cfg);
            let span = (max_sec - min_sec).max(0.001);
            if cfg.playing && cfg.speed > 0.0 {
                cfg.procedural_elapsed_sec += dt * cfg.speed;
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
                let style = resolve_procedural_motion_style(cfg.active_clip.as_deref());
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
        if switch_to.is_none() && !cfg.subframes && !has_concurrent_subframes {
            continue;
        }

        let mut entities = vec![root];
        entities.extend(children_q.iter_descendants(root));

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
    use bevy::platform::collections::HashMap as BevyHashMap;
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

        let mut named = BevyHashMap::default();
        named.insert("Idle".into(), clip_h.clone());
        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: BevyHashMap::default(),
            meshes: Vec::new(),
            named_meshes: BevyHashMap::default(),
            materials: Vec::new(),
            named_materials: BevyHashMap::default(),
            nodes: Vec::new(),
            named_nodes: BevyHashMap::default(),
            skins: Vec::new(),
            named_skins: BevyHashMap::default(),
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
                    sub_mesh_overrides: std::collections::HashMap::new(),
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
            named_scenes: BevyHashMap::default(),
            meshes: Vec::new(),
            named_meshes: BevyHashMap::default(),
            materials: Vec::new(),
            named_materials: BevyHashMap::default(),
            nodes: Vec::new(),
            named_nodes: BevyHashMap::default(),
            skins: Vec::new(),
            named_skins: BevyHashMap::default(),
            default_scene: None,
            animations: vec![clip_h],
            named_animations: BevyHashMap::default(),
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
                sub_mesh_overrides: std::collections::HashMap::new(),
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
            named_scenes: BevyHashMap::default(),
            meshes: Vec::new(),
            named_meshes: BevyHashMap::default(),
            materials: Vec::new(),
            named_materials: BevyHashMap::default(),
            nodes: Vec::new(),
            named_nodes: BevyHashMap::default(),
            skins: Vec::new(),
            named_skins: BevyHashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: BevyHashMap::default(),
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
                    sub_mesh_overrides: std::collections::HashMap::new(),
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
            named_scenes: BevyHashMap::default(),
            meshes: Vec::new(),
            named_meshes: BevyHashMap::default(),
            materials: Vec::new(),
            named_materials: BevyHashMap::default(),
            nodes: Vec::new(),
            named_nodes: BevyHashMap::default(),
            skins: Vec::new(),
            named_skins: BevyHashMap::default(),
            default_scene: None,
            animations: Vec::new(),
            named_animations: BevyHashMap::default(),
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
            sub_mesh_overrides: std::collections::HashMap::new(),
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
            let mut named = BevyHashMap::default();
            named.insert("涡轮1Action".into(), c1.clone());
            named.insert("涡轮2Action".into(), c2.clone());
            named.insert("涡轮3Action".into(), c3.clone());
            let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
                scenes: Vec::new(),
                named_scenes: BevyHashMap::default(),
                meshes: Vec::new(),
                named_meshes: BevyHashMap::default(),
                materials: Vec::new(),
                named_materials: BevyHashMap::default(),
                nodes: Vec::new(),
                named_nodes: BevyHashMap::default(),
                skins: Vec::new(),
                named_skins: BevyHashMap::default(),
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
                        sub_mesh_overrides: std::collections::HashMap::new(),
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
        let mut named = BevyHashMap::default();
        named.insert("涡轮1Action".into(), c1.clone());
        named.insert("涡轮2Action".into(), c2.clone());
        named.insert("涡轮3Action".into(), c3.clone());
        let gltf_h = app.world_mut().resource_mut::<Assets<Gltf>>().add(Gltf {
            scenes: Vec::new(),
            named_scenes: BevyHashMap::default(),
            meshes: Vec::new(),
            named_meshes: BevyHashMap::default(),
            materials: Vec::new(),
            named_materials: BevyHashMap::default(),
            nodes: Vec::new(),
            named_nodes: BevyHashMap::default(),
            skins: Vec::new(),
            named_skins: BevyHashMap::default(),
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
                    sub_mesh_overrides: std::collections::HashMap::new(),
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
}
