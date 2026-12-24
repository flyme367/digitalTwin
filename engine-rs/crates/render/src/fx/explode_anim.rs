//! Sub-mesh explosion & gather animation with zero-pivot E6 guard (`F14.4`, `E6`).

use std::collections::BTreeMap;

use bevy::camera::primitives::MeshAabb;
use bevy::ecs::system::SystemParam;
use bevy::gltf::GltfMeshName;
use bevy::platform::collections::HashSet;
use bevy::prelude::*;
use digitaltwin_scene::{TwinEasingKind, TwinNodeKind, TwinNodePayload, TwinSceneDocument};

use crate::{
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

use super::{
    FxDiagnosticCode, FxDiagnostics, FxInteractionSignals, eval_named_easing, prop_bool,
    prop_easing, prop_f32, prop_str, prop_str_list,
};

#[derive(Debug, Clone)]
struct ExplodePartTarget {
    entity: Entity,
    node_id: Option<String>,
    base_translation: Vec3,
    radial_offset: Vec3,
    base_bounds_center: Option<[f32; 3]>,
}

/// Active explode/gather animation controller (`F14.4`, `E6`).
#[derive(Component, Debug, Clone)]
pub struct ExplodeAnimationRunner {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Explode animation node ID.
    pub node_id: String,
    /// Target group or GLTF node ID.
    pub target_group_id: String,
    /// All scene node IDs whose stationary left-click triggers explosion.
    trigger_node_ids: HashSet<String>,
    /// Direct child node IDs when exploding a node group.
    child_node_ids: Vec<String>,
    /// Explicit non-proxy fragment node IDs configured via `fragmentBindings`.
    fragment_bindings: Vec<String>,
    /// True when `fragmentBindings` was explicitly populated by the user/preset.
    has_explicit_fragment_bindings: bool,
    /// Per-`GltfModel` root ID allow-list of Bevy `Name`/`GltfMeshName` values extracted from
    /// glTF metadata proxy entries (`gltfSubMesh` / `gltfSubGroup` / `source-mesh-group`) in
    /// `fragmentBindings`. An empty set means all `Mesh3d` descendants of that glTF root.
    gltf_fragment_names: BTreeMap<String, HashSet<String>>,
    /// Node IDs in the target group/node that are async `GltfModel` roots.
    gltf_node_ids: HashSet<String>,
    /// Speed to move sub-meshes outward.
    pub explode_speed: f32,
    /// Speed to reassemble sub-meshes.
    pub gather_speed: f32,
    /// Whether explode controller is enabled (`enable`).
    pub enable: bool,
    /// Easing curve applied during explode (`target_alpha >= 0.5`).
    pub explode_easing: TwinEasingKind,
    /// Named easing curve applied during explode (`explodeEasingName`).
    pub explode_easing_name: String,
    /// Easing curve applied during gather (`target_alpha < 0.5`).
    pub gather_easing: TwinEasingKind,
    /// Named easing curve applied during gather (`gatherEasingName`).
    pub gather_easing_name: String,
    /// Distance multiplier.
    pub distance_factor: f32,
    /// Current progress (`0.0` assembled .. `1.0` exploded).
    pub alpha: f32,
    /// Target progress (`0.0` or `1.0`).
    pub target_alpha: f32,
    /// Resolved sub-mesh parts + computed safe outward vectors.
    parts: Vec<ExplodePartTarget>,
    /// True once parts have been bound.
    bound: bool,
    /// True when initial bind found multiple parts all sharing `(0,0,0)` local pivots (`E6`).
    zero_pivots_detected: bool,
}

pub(super) fn is_gltf_metadata_proxy(node: &digitaltwin_scene::TwinSceneNode) -> bool {
    let is_sub_mesh = prop_bool(node, &["gltfSubMesh"], false)
        && !prop_bool(node, &["userLinkedInstance"], false);
    let is_sub_group = prop_bool(node, &["gltfSubGroup"], false);
    let is_source_mesh_group = prop_str(node, &["kitPieceType", "pieceType"])
        .is_some_and(|k| k.eq_ignore_ascii_case("source-mesh-group"))
        && prop_str(node, &["gltfRootId"]).is_some_and(|id| !id.trim().is_empty());
    is_sub_mesh || is_sub_group || is_source_mesh_group
}

pub(super) fn resolve_proxy_gltf_root_id(
    doc: &TwinSceneDocument,
    node: &digitaltwin_scene::TwinSceneNode,
) -> Option<String> {
    if let Some(root_id) = prop_str(node, &["gltfRootId"])
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        return Some(root_id.to_owned());
    }
    let mut cur_parent = node.parent_id.as_deref();
    for _ in 0..32 {
        let pid = cur_parent?;
        let parent = doc.nodes.iter().find(|n| n.id == pid)?;
        if parent.kind == TwinNodeKind::GltfModel {
            return Some(parent.id.clone());
        }
        cur_parent = parent.parent_id.as_deref();
    }
    None
}

pub(super) fn collect_proxy_gltf_names(
    doc: &TwinSceneDocument,
    proxy_id: &str,
    out: &mut HashSet<String>,
) {
    let mut visited = HashSet::new();
    let mut queue = vec![proxy_id.to_owned()];
    while let Some(cur_id) = queue.pop() {
        if !visited.insert(cur_id.clone()) {
            continue;
        }
        let Some(node) = doc.nodes.iter().find(|n| n.id == cur_id) else {
            continue;
        };
        let is_source_mesh_group = prop_str(node, &["kitPieceType", "pieceType"])
            .is_some_and(|k| k.eq_ignore_ascii_case("source-mesh-group"));
        if !is_source_mesh_group {
            if let Some(mesh_name) = prop_str(node, &["gltfMeshName", "sourceMeshName"])
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                out.insert(mesh_name.to_owned());
            }
            let trimmed_name = node.name.trim();
            if !trimmed_name.is_empty() {
                out.insert(trimmed_name.to_owned());
            }
        }
        for child in &doc.nodes {
            if child.parent_id.as_deref() == Some(cur_id.as_str())
                && !super::is_non_mesh_fx_child(child)
            {
                queue.push(child.id.clone());
            }
        }
    }
}

fn collect_group_children(
    doc: &TwinSceneDocument,
    target_group_id: &str,
) -> (Vec<String>, HashSet<String>, HashSet<String>) {
    let mut direct = Vec::new();
    let mut all_ids = HashSet::new();
    let mut gltf_ids = HashSet::new();
    all_ids.insert(target_group_id.to_owned());
    if doc
        .nodes
        .iter()
        .any(|n| n.id == target_group_id && n.visible && n.kind == TwinNodeKind::GltfModel)
    {
        gltf_ids.insert(target_group_id.to_owned());
    }
    let mut proxy_queue = Vec::new();
    for n in &doc.nodes {
        if n.parent_id.as_deref() == Some(target_group_id) && !super::is_non_mesh_fx_child(n) {
            all_ids.insert(n.id.clone());
            if is_gltf_metadata_proxy(n) {
                proxy_queue.push(n.id.clone());
                continue;
            }
            direct.push(n.id.clone());
            if n.visible && n.kind == TwinNodeKind::GltfModel {
                gltf_ids.insert(n.id.clone());
            }
        }
    }
    let mut queue = direct.clone();
    queue.extend(proxy_queue);
    while let Some(cur) = queue.pop() {
        for n in &doc.nodes {
            if n.parent_id.as_deref() == Some(cur.as_str()) && all_ids.insert(n.id.clone()) {
                if n.visible && n.kind == TwinNodeKind::GltfModel {
                    gltf_ids.insert(n.id.clone());
                }
                queue.push(n.id.clone());
            }
        }
    }
    (direct, all_ids, gltf_ids)
}

fn golden_spiral_dir(index: usize) -> Vec3 {
    let i = index as f32 + 0.5;
    let phi = i * std::f32::consts::PI * (3.0 - 5.0_f32.sqrt());
    let y = 1.0 - (i / 12.0).fract() * 1.4;
    let r = (1.0 - y * y).max(0.0).sqrt();
    Vec3::new(phi.cos() * r, y.abs().max(0.15), phi.sin() * r).normalize_or(Vec3::Y)
}

fn sanitize_explode_speed(speed: f32) -> f32 {
    if speed.is_finite() {
        speed.clamp(0.1, 100.0)
    } else {
        5.0
    }
}

fn sanitize_distance_factor(factor: f32) -> f32 {
    if factor.is_finite() {
        factor.clamp(0.05, 100.0)
    } else {
        1.0
    }
}

/// Spawns an [`ExplodeAnimationRunner`] entity for an `ExplodeAnimation` node (`F14.4`).
pub fn spawn_explode_animation_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::ExplodeAnimation {
        target_group_id,
        explode_speed,
        gather_speed,
        distance_factor,
        ext,
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let (child_node_ids, mut trigger_node_ids, mut gltf_node_ids) =
        collect_group_children(ctx.twin_doc, target_group_id);
    let ext_fragments: Vec<String> = ext
        .fragment_bindings
        .iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect();
    let raw_fragment_bindings: Vec<String> = if !ext_fragments.is_empty() {
        ext_fragments
    } else {
        prop_str_list(
            ctx.node,
            &["fragmentBindings", "fragment-bindings", "fragment_bindings"],
        )
        .unwrap_or_default()
        .into_iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect()
    };
    let has_explicit_fragment_bindings = !raw_fragment_bindings.is_empty();
    let mut fragment_bindings: Vec<String> = Vec::with_capacity(raw_fragment_bindings.len());
    let mut gltf_fragment_names: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    for fid in raw_fragment_bindings {
        let (_, sub_ids, sub_gltf) = collect_group_children(ctx.twin_doc, &fid);
        trigger_node_ids.extend(sub_ids);
        gltf_node_ids.extend(sub_gltf);
        // Expanded glTF metadata proxy nodes (`gltfSubMesh`, `gltfSubGroup`,
        // `source-mesh-group` with `gltfRootId`) have empty ECS transforms and must never
        // shadow real Bevy `SceneRoot` `Mesh3d` descendants. Instead, capture their glTF
        // mesh/node names so partial sub-mesh `fragmentBindings` filter real meshes cleanly.
        if let Some(proxy_node) = ctx
            .twin_doc
            .nodes
            .iter()
            .find(|n| n.id == fid && is_gltf_metadata_proxy(n))
        {
            let gltf_root_id = resolve_proxy_gltf_root_id(ctx.twin_doc, proxy_node)
                .unwrap_or_else(|| target_group_id.clone());
            if !gltf_root_id.is_empty() {
                trigger_node_ids.insert(gltf_root_id.clone());
                if ctx
                    .twin_doc
                    .nodes
                    .iter()
                    .any(|n| n.id == gltf_root_id && n.visible && n.kind == TwinNodeKind::GltfModel)
                {
                    gltf_node_ids.insert(gltf_root_id.clone());
                }
                let entry = gltf_fragment_names.entry(gltf_root_id).or_default();
                collect_proxy_gltf_names(ctx.twin_doc, &fid, entry);
            }
        } else {
            fragment_bindings.push(fid);
        }
    }

    let trigger_action = prop_str(ctx.node, &["fxTriggerAction"]).unwrap_or("");
    let enable = if trigger_action == "enable-boom-animation"
        || trigger_action == "disable-boom-animation"
    {
        true
    } else {
        prop_bool(ctx.node, &["enable", "enabled"], true)
    };
    let initial_exploded = prop_bool(ctx.node, &["initial-explode", "exploded"], false);
    let (init_alpha, init_target_alpha) = match trigger_action {
        "enable-boom-animation" => (0.0, 1.0),
        "disable-boom-animation" => (1.0, 0.0),
        _ if ctx.node.extra_props.contains_key("previewProgress") => {
            let v = if enable {
                prop_f32(ctx.node, &["previewProgress"], 0.0).clamp(0.0, 1.0)
            } else {
                0.0
            };
            (v, v)
        }
        _ => {
            let v = if enable && initial_exploded { 1.0 } else { 0.0 };
            (v, v)
        }
    };
    let explode_easing = prop_easing(
        ctx.node,
        &["explodeEasing", "explode-easing", "explode_easing"],
        TwinEasingKind::None,
    );
    let gather_easing = prop_easing(
        ctx.node,
        &["gatherEasing", "gather-easing", "gather_easing"],
        TwinEasingKind::None,
    );
    let explode_easing_name =
        if !ext.explode_easing_name.trim().is_empty() && ext.explode_easing_name != "none" {
            ext.explode_easing_name.clone()
        } else {
            prop_str(
                ctx.node,
                &["explodeEasing", "explode-easing", "explode_easing"],
            )
            .unwrap_or(&ext.explode_easing_name)
            .to_owned()
        };
    let gather_easing_name =
        if !ext.gather_easing_name.trim().is_empty() && ext.gather_easing_name != "none" {
            ext.gather_easing_name.clone()
        } else {
            prop_str(
                ctx.node,
                &["gatherEasing", "gather-easing", "gather_easing"],
            )
            .unwrap_or(&ext.gather_easing_name)
            .to_owned()
        };

    let mut ecmd = ctx.commands.spawn((
        Transform::IDENTITY,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        ExplodeAnimationRunner {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            target_group_id: target_group_id.clone(),
            trigger_node_ids,
            child_node_ids,
            fragment_bindings,
            has_explicit_fragment_bindings,
            gltf_fragment_names,
            gltf_node_ids,
            enable,
            explode_speed: sanitize_explode_speed(*explode_speed),
            gather_speed: sanitize_explode_speed(*gather_speed),
            explode_easing,
            explode_easing_name,
            gather_easing,
            gather_easing_name,
            distance_factor: sanitize_distance_factor(*distance_factor),
            alpha: init_alpha,
            target_alpha: init_target_alpha,
            parts: Vec::new(),
            bound: false,
            zero_pivots_detected: false,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    NodeSpawnOutcome::Handled
}

fn has_entity_mesh(
    entity: Entity,
    children_q: &Query<&Children>,
    transforms_q: &Query<(&mut Transform, Option<&Mesh3d>), Without<ExplodeAnimationRunner>>,
) -> bool {
    matches!(transforms_q.get(entity), Ok((_, Some(_))))
        || children_q
            .iter_descendants(entity)
            .any(|desc| matches!(transforms_q.get(desc), Ok((_, Some(_)))))
}

fn relative_transform_to_root(
    entity: Entity,
    stop_root: Option<Entity>,
    parent_q: &Query<&ChildOf>,
    transforms_q: &Query<(&mut Transform, Option<&Mesh3d>), Without<ExplodeAnimationRunner>>,
) -> (Transform, Transform) {
    let Ok((ent_tf, _)) = transforms_q.get(entity) else {
        return (Transform::IDENTITY, Transform::IDENTITY);
    };
    let Some(root_ent) = stop_root else {
        return (*ent_tf, Transform::IDENTITY);
    };
    if entity == root_ent {
        return (*ent_tf, Transform::IDENTITY);
    }
    let mut acc_parent_tf = Transform::IDENTITY;
    let mut cur = entity;
    for _ in 0..32 {
        let Ok(child_of) = parent_q.get(cur) else {
            break;
        };
        let parent = child_of.parent();
        if parent == root_ent {
            break;
        }
        if let Ok((p_tf, _)) = transforms_q.get(parent) {
            acc_parent_tf = p_tf.mul_transform(acc_parent_tf);
        }
        cur = parent;
    }
    (acc_parent_tf.mul_transform(*ent_tf), acc_parent_tf)
}

fn transform_radial_into_parent_space(acc_parent_tf: Transform, radial: Vec3) -> Vec3 {
    let mat = acc_parent_tf.to_matrix();
    if mat.determinant().abs() > 1e-6 {
        mat.inverse().transform_vector3(radial)
    } else {
        acc_parent_tf.rotation.inverse() * radial
    }
}

fn entity_matches_gltf_names(
    entity: Entity,
    stop_root: Entity,
    allowed_names: &HashSet<String>,
    parent_q: &Query<&ChildOf>,
    names_q: &Query<(Option<&Name>, Option<&GltfMeshName>)>,
) -> bool {
    let mut cur = entity;
    for _ in 0..32 {
        if cur == stop_root {
            break;
        }
        if let Ok((name, mesh_name)) = names_q.get(cur) {
            if let Some(n) = name
                && allowed_names.contains(n.as_str().trim())
            {
                return true;
            }
            if let Some(gn) = mesh_name
                && allowed_names.contains(gn.0.as_str().trim())
            {
                return true;
            }
        }
        let Ok(child_of) = parent_q.get(cur) else {
            break;
        };
        cur = child_of.parent();
    }
    false
}

fn has_any_named_mesh_ancestor(
    entity: Entity,
    stop_root: Entity,
    parent_q: &Query<&ChildOf>,
    names_q: &Query<(Option<&Name>, Option<&GltfMeshName>)>,
) -> bool {
    let mut cur = entity;
    for _ in 0..32 {
        if cur == stop_root {
            break;
        }
        if let Ok((name, mesh_name)) = names_q.get(cur)
            && (name.is_some_and(|n| !n.as_str().trim().is_empty())
                || mesh_name.is_some_and(|gn| !gn.0.as_str().trim().is_empty()))
        {
            return true;
        }
        let Ok(child_of) = parent_q.get(cur) else {
            break;
        };
        cur = child_of.parent();
    }
    false
}

#[allow(clippy::too_many_arguments)]
fn try_bind_explode_parts(
    runner: &mut ExplodeAnimationRunner,
    registry: &NodeVisualRegistry,
    diagnostics: &mut Option<ResMut<FxDiagnostics>>,
    parent_q: &Query<&ChildOf>,
    children_q: &Query<&Children>,
    names_q: &Query<(Option<&Name>, Option<&GltfMeshName>)>,
    transforms_q: &Query<(&mut Transform, Option<&Mesh3d>), Without<ExplodeAnimationRunner>>,
    meshes: &Assets<Mesh>,
) {
    // Wait until every async GltfModel in the target subtree (including nested TransformGroups
    // or siblings alongside already-spawned Primitives) has registered and spawned Mesh3d parts.
    let waiting_for_async_gltf = runner.gltf_node_ids.iter().any(|gid| {
        registry
            .get(runner.slot, gid)
            .and_then(|r| r.root_entity)
            .is_none_or(|e| !has_entity_mesh(e, children_q, transforms_q))
    });
    if waiting_for_async_gltf {
        return;
    }

    let mut ordered_target_ids: Vec<&str> = Vec::new();
    let mut seen_target_ids: HashSet<&str> = HashSet::new();
    let source_ids: &[String] = if runner.has_explicit_fragment_bindings {
        &runner.fragment_bindings
    } else {
        &runner.child_node_ids
    };
    for cid in source_ids {
        if seen_target_ids.insert(cid.as_str()) {
            ordered_target_ids.push(cid.as_str());
        }
    }

    let mut seen_entities: HashSet<Entity> = HashSet::new();
    let mut candidate_entities: Vec<(Entity, Option<String>, Option<Entity>)> = Vec::new();
    for cid in ordered_target_ids {
        let Some(e) = registry.get(runner.slot, cid).and_then(|r| r.root_entity) else {
            continue;
        };
        let has_direct_mesh = matches!(transforms_q.get(e), Ok((_, Some(_))));
        if has_direct_mesh {
            if seen_entities.insert(e) {
                candidate_entities.push((e, Some(cid.to_owned()), None));
            }
            continue;
        }
        let mut found_mesh_desc = false;
        for desc in children_q.iter_descendants(e) {
            if let Ok((_, Some(_))) = transforms_q.get(desc) {
                if seen_entities.insert(desc) {
                    candidate_entities.push((desc, None, Some(e)));
                }
                found_mesh_desc = true;
            }
        }
        if !found_mesh_desc && seen_entities.insert(e) {
            candidate_entities.push((e, Some(cid.to_owned()), None));
        }
    }

    // Resolve explicit glTF sub-mesh / sub-group fragment bindings by matching real Bevy
    // `SceneRoot` `Mesh3d` descendants against the bound glTF `Name`/`GltfMeshName` set.
    if runner.has_explicit_fragment_bindings && !runner.gltf_fragment_names.is_empty() {
        for (gltf_root_id, allowed_names) in &runner.gltf_fragment_names {
            let Some(gltf_root) = registry
                .get(runner.slot, gltf_root_id)
                .and_then(|r| r.root_entity)
            else {
                continue;
            };
            let all_mesh_descs: Vec<Entity> = children_q
                .iter_descendants(gltf_root)
                .filter(|desc| matches!(transforms_q.get(*desc), Ok((_, Some(_)))))
                .collect();
            if allowed_names.is_empty() {
                for desc in all_mesh_descs {
                    if seen_entities.insert(desc) {
                        candidate_entities.push((desc, None, Some(gltf_root)));
                    }
                }
            } else {
                let matched: Vec<Entity> = all_mesh_descs
                    .iter()
                    .copied()
                    .filter(|desc| {
                        entity_matches_gltf_names(
                            *desc,
                            gltf_root,
                            allowed_names,
                            parent_q,
                            names_q,
                        )
                    })
                    .collect();
                if !matched.is_empty() {
                    for desc in matched {
                        if seen_entities.insert(desc) {
                            candidate_entities.push((desc, None, Some(gltf_root)));
                        }
                    }
                } else {
                    let any_named = all_mesh_descs.iter().any(|desc| {
                        has_any_named_mesh_ancestor(*desc, gltf_root, parent_q, names_q)
                    });
                    if !any_named {
                        for desc in all_mesh_descs {
                            if seen_entities.insert(desc) {
                                candidate_entities.push((desc, None, Some(gltf_root)));
                            }
                        }
                    }
                }
            }
        }
    }

    if candidate_entities.is_empty()
        && !runner.has_explicit_fragment_bindings
        && let Some(group_root) = registry
            .get(runner.slot, &runner.target_group_id)
            .and_then(|r| r.root_entity)
    {
        for desc in children_q.iter_descendants(group_root) {
            if let Ok((_, Some(_))) = transforms_q.get(desc)
                && seen_entities.insert(desc)
            {
                candidate_entities.push((desc, None, Some(group_root)));
            }
        }
    }

    if candidate_entities.is_empty() {
        return;
    }

    let mut raw_entries = Vec::with_capacity(candidate_entities.len());
    let mut all_zero_pivots = true;
    let mut centroid_sum = Vec3::ZERO;

    for (idx, (ent, node_id, stop_root)) in candidate_entities.into_iter().enumerate() {
        let Ok((ent_tf, mesh3d)) = transforms_q.get(ent) else {
            continue;
        };
        let base_translation = ent_tf.translation;
        let aabb_centroid = mesh3d
            .and_then(|m| meshes.get(&m.0))
            .and_then(|m| m.get_aabb())
            .map(|aabb| Vec3::from(aabb.center));
        let (rel_tf, acc_parent_tf) =
            relative_transform_to_root(ent, stop_root, parent_q, transforms_q);
        if rel_tf.translation.length_squared() >= 1e-6 {
            all_zero_pivots = false;
        }
        let eff_center = match aabb_centroid {
            Some(c) => rel_tf.transform_point(c),
            None => rel_tf.translation,
        };
        centroid_sum += eff_center;
        raw_entries.push((
            idx,
            ent,
            node_id,
            base_translation,
            acc_parent_tf,
            eff_center,
        ));
    }

    if raw_entries.len() <= 1 {
        runner.parts.clear();
        runner.bound = true;
        return;
    }

    runner.zero_pivots_detected = all_zero_pivots && raw_entries.len() >= 2;
    if runner.zero_pivots_detected
        && let Some(diag) = diagnostics.as_deref_mut()
    {
        diag.record(
            runner.slot,
            &runner.node_id,
            FxDiagnosticCode::ExplodeAnimZeroPivots,
            format!(
                "ExplodeAnimation '{}' sub-meshes share (0,0,0) pivots; using mesh AABB centroids",
                runner.node_id
            ),
        );
    }

    let safe_distance = sanitize_distance_factor(runner.distance_factor);
    runner.distance_factor = safe_distance;
    let group_center = centroid_sum / (raw_entries.len() as f32);
    let mut parts = Vec::with_capacity(raw_entries.len());
    for (idx, ent, node_id, base_tf, acc_parent_tf, eff_center) in raw_entries {
        let delta = eff_center - group_center;
        let radial = if delta.length_squared() > 1e-5 {
            let mag = delta.length().max(0.8);
            delta.normalize() * (mag * safe_distance)
        } else {
            golden_spiral_dir(idx) * safe_distance.max(1.0)
        };
        let local_radial = transform_radial_into_parent_space(acc_parent_tf, radial);
        let base_bounds_center = node_id
            .as_deref()
            .and_then(|id| registry.get(runner.slot, id))
            .and_then(|r| r.world_bounds.map(|b| b.center));
        parts.push(ExplodePartTarget {
            entity: ent,
            node_id,
            base_translation: base_tf,
            radial_offset: local_radial,
            base_bounds_center,
        });
    }

    runner.parts = parts;
    runner.bound = true;
}

/// Grouped ECS resources/queries for [`step_explode_animations`].
#[derive(SystemParam)]
pub struct ExplodeAnimParams<'w, 's> {
    time: Res<'w, Time>,
    signals: Option<Res<'w, FxInteractionSignals>>,
    registry: ResMut<'w, NodeVisualRegistry>,
    diagnostics: Option<ResMut<'w, FxDiagnostics>>,
    meshes: Res<'w, Assets<Mesh>>,
    parent_q: Query<'w, 's, &'static ChildOf>,
    children_q: Query<'w, 's, &'static Children>,
    names_q: Query<'w, 's, (Option<&'static Name>, Option<&'static GltfMeshName>)>,
    runners_q: Query<'w, 's, &'static mut ExplodeAnimationRunner>,
    transforms_q: Query<
        'w,
        's,
        (&'static mut Transform, Option<&'static Mesh3d>),
        Without<ExplodeAnimationRunner>,
    >,
}

/// Steps all active [`ExplodeAnimationRunner`] entities in `PostUpdate`, supporting left-click explode
/// and stationary right-click gather while maintaining `NodeWorldBounds`.
pub fn step_explode_animations(mut params: ExplodeAnimParams<'_, '_>) {
    let dt = params.time.delta_secs().min(0.1);
    for mut runner in &mut params.runners_q {
        if !runner.bound {
            try_bind_explode_parts(
                &mut runner,
                &params.registry,
                &mut params.diagnostics,
                &params.parent_q,
                &params.children_q,
                &params.names_q,
                &params.transforms_q,
                &params.meshes,
            );
        }
        if !runner.enable {
            continue;
        }

        if let Some(sig) = params.signals.as_deref() {
            if sig.has_right_click(runner.slot) {
                runner.target_alpha = 0.0;
            }
            let mut emitted_zero_pivot = false;
            for clicked in sig.left_clicks(runner.slot) {
                if let Some(hit_id) = clicked
                    && runner.trigger_node_ids.contains(hit_id)
                {
                    runner.target_alpha = if runner.target_alpha > 0.5 { 0.0 } else { 1.0 };
                    if runner.zero_pivots_detected
                        && !emitted_zero_pivot
                        && let Some(diag) = params.diagnostics.as_deref_mut()
                    {
                        diag.record(
                            runner.slot,
                            &runner.node_id,
                            FxDiagnosticCode::ExplodeAnimZeroPivots,
                            format!(
                                "ExplodeAnimation '{}' sub-meshes share (0,0,0) pivots; using mesh AABB centroids",
                                runner.node_id
                            ),
                        );
                        emitted_zero_pivot = true;
                    }
                }
            }
        }

        let rate = sanitize_explode_speed(if runner.target_alpha > runner.alpha {
            runner.explode_speed
        } else {
            runner.gather_speed
        });
        let step = (rate * 0.25 * dt).max(0.0);
        if (runner.alpha - runner.target_alpha).abs() <= 1e-4 {
            runner.alpha = runner.target_alpha;
        } else if runner.alpha < runner.target_alpha {
            runner.alpha = (runner.alpha + step).min(runner.target_alpha);
        } else {
            runner.alpha = (runner.alpha - step).max(runner.target_alpha);
        }

        let (easing, easing_name) = if runner.target_alpha >= 0.5 {
            (runner.explode_easing, runner.explode_easing_name.as_str())
        } else {
            (runner.gather_easing, runner.gather_easing_name.as_str())
        };
        let eased_alpha = eval_named_easing(easing_name, easing, runner.alpha);
        let slot = runner.slot;
        for part in &runner.parts {
            let Ok((mut tf, _)) = params.transforms_q.get_mut(part.entity) else {
                continue;
            };
            let offset = part.radial_offset * eased_alpha;
            tf.translation = part.base_translation + offset;
            if let (Some(nid), Some(base_c)) = (part.node_id.as_deref(), part.base_bounds_center) {
                let existing_size = params
                    .registry
                    .get(slot, nid)
                    .and_then(|r| r.world_bounds)
                    .map_or([1.0, 1.0, 1.0], |b| b.size);
                params.registry.set_world_bounds(
                    slot,
                    nid,
                    NodeWorldBounds {
                        center: [
                            base_c[0] + offset.x,
                            base_c[1] + offset.y,
                            base_c[2] + offset.z,
                        ],
                        size: existing_size,
                    },
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{spawn_explode_animation_node, step_explode_animations};
    use crate::env::SlotSurfaceModifiers;
    use crate::fx::{FxDiagnosticCode, FxDiagnostics, FxInteractionSignals};
    use crate::registry::NodeVisualRegistry;
    use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
    use bevy::camera::visibility::RenderLayers;
    use bevy::platform::collections::HashMap;
    use bevy::prelude::*;
    use digitaltwin_scene::{TwinNodeKind, TwinNodePayload, TwinSceneDocument, TwinSceneNode};
    use std::time::Duration;

    #[test]
    fn explode_detects_zero_pivots_e6_uses_aabb_centroids_and_gathers_on_right_click() {
        let group = TwinSceneNode {
            id: "grp-1".to_owned(),
            ..TwinSceneNode::default()
        };
        let p1 = TwinSceneNode {
            id: "p1".to_owned(),
            parent_id: Some("grp-1".to_owned()),
            ..TwinSceneNode::default()
        };
        let p2 = TwinSceneNode {
            id: "p2".to_owned(),
            parent_id: Some("grp-1".to_owned()),
            ..TwinSceneNode::default()
        };
        let anim = TwinSceneNode {
            id: "exp-1".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-1".to_owned(),
                explode_speed: 6.0,
                gather_speed: 6.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![group, p1, p2, anim.clone()],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_explode_animations);

        let mut m1 = Mesh::from(Cuboid::new(1.0, 1.0, 1.0));
        m1.translate_by(Vec3::new(-3.0, 0.0, 0.0));
        let mut m2 = Mesh::from(Cuboid::new(1.0, 1.0, 1.0));
        m2.translate_by(Vec3::new(3.0, 0.0, 0.0));
        let h1 = app.world_mut().resource_mut::<Assets<Mesh>>().add(m1);
        let h2 = app.world_mut().resource_mut::<Assets<Mesh>>().add(m2);

        // Both parts share (0, 0, 0) transform pivot!
        let e1 = app
            .world_mut()
            .spawn((Transform::default(), Mesh3d(h1)))
            .id();
        let e2 = app
            .world_mut()
            .spawn((Transform::default(), Mesh3d(h2)))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "p1", e1);
                        reg.register_root(0, "p2", e2);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Trigger left-click explosion
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("grp-1".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }

        assert!(
            app.world()
                .resource::<FxDiagnostics>()
                .entries
                .iter()
                .any(|d| d.code == FxDiagnosticCode::ExplodeAnimZeroPivots)
        );
        let x1 = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .expect("t1")
            .translation
            .x;
        let x2 = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .expect("t2")
            .translation
            .x;
        assert!(x1 < -1.0, "expected p1 exploded toward -X, got {x1}");
        assert!(x2 > 1.0, "expected p2 exploded toward +X, got {x2}");

        // Right-click reassembles
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        for _ in 0..10 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let x1_reset = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .expect("t1")
            .translation
            .x;
        assert!(
            x1_reset.abs() < 0.05,
            "expected p1 gathered back to 0, got {x1_reset}"
        );
    }

    #[test]
    fn explode_rebinds_when_async_gltf_child_meshes_arrive_on_later_frame() {
        let group = TwinSceneNode {
            id: "grp-async".to_owned(),
            ..TwinSceneNode::default()
        };
        let gltf_child = TwinSceneNode {
            id: "gltf-1".to_owned(),
            parent_id: Some("grp-async".to_owned()),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        let anim = TwinSceneNode {
            id: "exp-async".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-async".to_owned(),
                explode_speed: 6.0,
                gather_speed: 6.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![group, gltf_child, anim.clone()],
            ..Default::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_explode_animations);

        let gltf_root = app.world_mut().spawn(Transform::default()).id();
        let world = app.world_mut();
        world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
            world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                    reg.register_root(0, "gltf-1", gltf_root);
                    let mut cmds = world.commands();
                    let mat_map = HashMap::new();
                    let mut ctx = NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &anim,
                        twin_doc: &doc,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: SlotSurfaceModifiers::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut cmds,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut reg,
                        fx_diagnostics: None,
                    };
                    assert_eq!(
                        spawn_explode_animation_node(&mut ctx),
                        NodeSpawnOutcome::Handled
                    );
                });
            });
        });
        app.world_mut().flush();
        app.update(); // Frame 1 before GLTF finishes loading

        // Frame 2: async GLTF meshes spawn under gltf_root
        let m1 = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let m2 = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let sub1 = app
            .world_mut()
            .spawn((
                Transform::from_xyz(-3.0, 0.0, 0.0),
                Mesh3d(m1),
                ChildOf(gltf_root),
            ))
            .id();
        let sub2 = app
            .world_mut()
            .spawn((
                Transform::from_xyz(3.0, 0.0, 0.0),
                Mesh3d(m2),
                ChildOf(gltf_root),
            ))
            .id();

        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("grp-async".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let x1 = app
            .world()
            .get::<Transform>(sub1)
            .expect("sub1 tf")
            .translation
            .x;
        let x2 = app
            .world()
            .get::<Transform>(sub2)
            .expect("sub2 tf")
            .translation
            .x;
        assert!(x1 < -3.5, "expected sub1 exploded < -3.5, got {x1}");
        assert!(x2 > 3.5, "expected sub2 exploded > 3.5, got {x2}");
    }

    #[test]
    fn explode_rebinds_nested_transform_group_async_gltf_on_later_frame() {
        let outer_group = TwinSceneNode {
            id: "grp-outer".to_owned(),
            ..TwinSceneNode::default()
        };
        let inner_group = TwinSceneNode {
            id: "grp-inner".to_owned(),
            parent_id: Some("grp-outer".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let gltf_child = TwinSceneNode {
            id: "gltf-nested".to_owned(),
            parent_id: Some("grp-inner".to_owned()),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        let anim = TwinSceneNode {
            id: "exp-nested".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-outer".to_owned(),
                explode_speed: 6.0,
                gather_speed: 6.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![outer_group, inner_group, gltf_child, anim.clone()],
            ..Default::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_explode_animations);

        let inner_ent = app.world_mut().spawn(Transform::default()).id();
        let gltf_root = app
            .world_mut()
            .spawn((Transform::default(), ChildOf(inner_ent)))
            .id();
        let mut exp_ent = Entity::PLACEHOLDER;
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "grp-inner", inner_ent);
                        reg.register_root(0, "gltf-nested", gltf_root);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                        exp_ent = reg
                            .get(0, "exp-nested")
                            .and_then(|r| r.root_entity)
                            .expect("exp-nested root");
                    });
                });
            });
        }
        app.world_mut().flush();
        app.update(); // Frame 1: nested GLTF meshes not yet spawned
        assert!(
            !app.world()
                .entity(exp_ent)
                .get::<super::ExplodeAnimationRunner>()
                .expect("runner")
                .bound,
            "nested TransformGroup -> async GltfModel must stay unbound before Mesh3d spawns"
        );

        // Frame 2: async GLTF meshes spawn under gltf_root
        let m1 = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let m2 = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let sub1 = app
            .world_mut()
            .spawn((
                Transform::from_xyz(-3.0, 0.0, 0.0),
                Mesh3d(m1),
                ChildOf(gltf_root),
            ))
            .id();
        let sub2 = app
            .world_mut()
            .spawn((
                Transform::from_xyz(3.0, 0.0, 0.0),
                Mesh3d(m2),
                ChildOf(gltf_root),
            ))
            .id();

        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("grp-outer".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        assert!(
            app.world()
                .entity(exp_ent)
                .get::<super::ExplodeAnimationRunner>()
                .expect("runner")
                .bound
        );
        let x1 = app
            .world()
            .get::<Transform>(sub1)
            .expect("sub1 tf")
            .translation
            .x;
        let x2 = app
            .world()
            .get::<Transform>(sub2)
            .expect("sub2 tf")
            .translation
            .x;
        assert!(x1 < -3.5, "expected nested sub1 exploded < -3.5, got {x1}");
        assert!(x2 > 3.5, "expected nested sub2 exploded > 3.5, got {x2}");
    }

    #[test]
    fn explode_waits_for_async_gltf_even_when_sibling_primitive_has_mesh() {
        let group = TwinSceneNode {
            id: "grp-mixed".to_owned(),
            ..TwinSceneNode::default()
        };
        let sub_group = TwinSceneNode {
            id: "grp-mixed-sub".to_owned(),
            parent_id: Some("grp-mixed".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let prim_node = TwinSceneNode {
            id: "prim-1".to_owned(),
            parent_id: Some("grp-mixed-sub".to_owned()),
            kind: TwinNodeKind::Primitive,
            ..TwinSceneNode::default()
        };
        let gltf_node = TwinSceneNode {
            id: "gltf-mixed".to_owned(),
            parent_id: Some("grp-mixed-sub".to_owned()),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        let anim = TwinSceneNode {
            id: "exp-mixed".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-mixed".to_owned(),
                explode_speed: 6.0,
                gather_speed: 6.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![group, sub_group, prim_node, gltf_node, anim.clone()],
            ..Default::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_explode_animations);

        let prim_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let sub_ent = app.world_mut().spawn(Transform::default()).id();
        let prim_ent = app
            .world_mut()
            .spawn((
                Transform::from_xyz(-3.0, 0.0, 0.0),
                Mesh3d(prim_mesh),
                ChildOf(sub_ent),
            ))
            .id();
        let gltf_root = app
            .world_mut()
            .spawn((Transform::default(), ChildOf(sub_ent)))
            .id();

        let mut exp_ent = Entity::PLACEHOLDER;
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "grp-mixed-sub", sub_ent);
                        reg.register_root(0, "prim-1", prim_ent);
                        reg.register_root(0, "gltf-mixed", gltf_root);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                        exp_ent = reg
                            .get(0, "exp-mixed")
                            .and_then(|r| r.root_entity)
                            .expect("exp-mixed root");
                    });
                });
            });
        }
        app.world_mut().flush();
        app.update(); // Frame 1: prim-1 has Mesh3d, gltf-mixed does NOT yet
        assert!(
            !app.world()
                .entity(exp_ent)
                .get::<super::ExplodeAnimationRunner>()
                .expect("runner")
                .bound,
            "mixed {{Primitive, async GltfModel}} must wait until async GltfModel spawns Mesh3d"
        );

        // Frame 2: async GLTF sub-mesh arrives at +X
        let m_gltf = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let gltf_sub = app
            .world_mut()
            .spawn((
                Transform::from_xyz(3.0, 0.0, 0.0),
                Mesh3d(m_gltf),
                ChildOf(gltf_root),
            ))
            .id();

        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("grp-mixed".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let runner = app
            .world()
            .entity(exp_ent)
            .get::<super::ExplodeAnimationRunner>()
            .expect("runner");
        assert!(runner.bound);
        assert_eq!(runner.parts.len(), 2);
        let x_prim = app
            .world()
            .get::<Transform>(prim_ent)
            .expect("prim tf")
            .translation
            .x;
        let x_gltf = app
            .world()
            .get::<Transform>(gltf_sub)
            .expect("gltf sub tf")
            .translation
            .x;
        assert!(x_prim < -3.5, "expected prim exploded < -3.5, got {x_prim}");
        assert!(
            x_gltf > 3.5,
            "expected async gltf sub exploded > 3.5, got {x_gltf}"
        );
    }

    #[test]
    fn explode_resolves_fragment_bindings_applies_easing_and_sanitizes_infinite_distance() {
        let group = TwinSceneNode {
            id: "grp-b".to_owned(),
            ..TwinSceneNode::default()
        };
        let p1 = TwinSceneNode {
            id: "p1".to_owned(),
            parent_id: Some("grp-b".to_owned()),
            ..TwinSceneNode::default()
        };
        let outside = TwinSceneNode {
            id: "outside-frag".to_owned(),
            ..TwinSceneNode::default()
        };
        let mut anim = TwinSceneNode {
            id: "exp-b".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-b".to_owned(),
                explode_speed: 2.0,
                gather_speed: 2.0,
                distance_factor: f32::INFINITY,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        anim.extra_props.insert(
            "fragmentBindings".to_owned(),
            digitaltwin_scene::TwinPropValue::StrList(vec![
                "p1".to_owned(),
                "outside-frag".to_owned(),
                "outside-frag".to_owned(),
            ]),
        );
        anim.extra_props.insert(
            "explodeEasing".to_owned(),
            digitaltwin_scene::TwinPropValue::Str("expOut".to_owned()),
        );
        anim.extra_props.insert(
            "gatherEasing".to_owned(),
            digitaltwin_scene::TwinPropValue::Str("expIn".to_owned()),
        );
        let doc = TwinSceneDocument {
            nodes: vec![group, p1, outside, anim.clone()],
            ..Default::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_explode_animations);

        let m1 = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let m2 = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let e1 = app
            .world_mut()
            .spawn((Transform::from_xyz(-4.0, 0.0, 0.0), Mesh3d(m1)))
            .id();
        let e_out = app
            .world_mut()
            .spawn((Transform::from_xyz(4.0, 0.0, 0.0), Mesh3d(m2)))
            .id();

        let mut exp_ent = Entity::PLACEHOLDER;
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "p1", e1);
                        reg.register_root(0, "outside-frag", e_out);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                        exp_ent = reg
                            .get(0, "exp-b")
                            .and_then(|r| r.root_entity)
                            .expect("exp-b entity");
                    });
                });
            });
            app.world_mut().flush();
        }

        let runner_init = app
            .world()
            .entity(exp_ent)
            .get::<super::ExplodeAnimationRunner>()
            .expect("runner");
        assert!(runner_init.distance_factor.is_finite());
        assert_eq!(
            runner_init.explode_easing,
            digitaltwin_scene::TwinEasingKind::ExpOut
        );
        assert_eq!(
            runner_init.gather_easing,
            digitaltwin_scene::TwinEasingKind::ExpIn
        );

        // Trigger explode via clicking `outside-frag` (verifies trigger_node_ids includes fragmentBindings)
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("outside-frag".to_owned()));
        app.update(); // dt = 0
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        // Step 2 frames (0.2s * 2.0 * 0.25 = 0.10 alpha): ExpOut(0.1) = 0.5, well above linear 0.1!
        for _ in 0..2 {
            app.update();
        }

        let runner_mid = app
            .world()
            .entity(exp_ent)
            .get::<super::ExplodeAnimationRunner>()
            .expect("runner mid");
        assert_eq!(
            runner_mid.parts.len(),
            2,
            "duplicate p1/outside-frag must bind exactly 2 unique parts"
        );
        let tf_out_mid = app
            .world()
            .entity(e_out)
            .get::<Transform>()
            .unwrap()
            .translation;
        assert!(
            tf_out_mid.is_finite(),
            "infinite distance must be sanitized"
        );
        assert!(
            tf_out_mid.x > 5.5,
            "expected ExpOut easing on outside-frag (base 4.0 + radial 4.0 * 0.5 = 6.0), got {}",
            tf_out_mid.x
        );

        // Finish explode to alpha = 1.0, then right-click gather (ExpIn drops fast from 1.0)
        for _ in 0..25 {
            app.update();
        }
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        for _ in 0..25 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let tf_p1_end = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation;
        let tf_out_end = app
            .world()
            .entity(e_out)
            .get::<Transform>()
            .unwrap()
            .translation;
        assert!(tf_p1_end.is_finite() && tf_out_end.is_finite());
        assert!(
            (tf_p1_end.x + 4.0).abs() < 1e-3,
            "expected p1 gathered back to -4.0, got {}",
            tf_p1_end.x
        );
        assert!(
            (tf_out_end.x - 4.0).abs() < 1e-3,
            "expected outside-frag gathered back to 4.0, got {}",
            tf_out_end.x
        );
    }

    #[test]
    fn explode_ignores_child_clip_animation_and_self_controller_on_gltf() {
        let mut doc = TwinSceneDocument::default();
        doc.nodes.push(TwinSceneNode {
            id: "gltf-root".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            children: vec!["gltf-clip".to_owned(), "explode-1".to_owned()],
            ..TwinSceneNode::default()
        });
        doc.nodes.push(TwinSceneNode {
            id: "gltf-clip".to_owned(),
            parent_id: Some("gltf-root".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            extra_props: std::collections::BTreeMap::from([(
                "kitPieceType".to_owned(),
                digitaltwin_scene::TwinPropValue::Str("animation".to_owned()),
            )]),
            ..TwinSceneNode::default()
        });
        doc.nodes.push(TwinSceneNode {
            id: "explode-1".to_owned(),
            parent_id: Some("gltf-root".to_owned()),
            kind: TwinNodeKind::ExplodeAnimation,
            visible: true,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "gltf-root".to_owned(),
                explode_speed: 6.0,
                gather_speed: 6.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        });

        let (direct, all_ids, gltf_ids) = super::collect_group_children(&doc, "gltf-root");
        assert!(
            direct.is_empty(),
            "controller/animation children must not shadow glTF descendant meshes: {direct:?}"
        );
        assert!(all_ids.contains("gltf-root"));
        assert!(gltf_ids.contains("gltf-root"));
    }

    #[test]
    fn bevy_gltf_parent_node_translations_avoid_false_zero_pivot_e6_and_reemit_on_click() {
        // Case A: Bevy glTF node hierarchy `gltf_root -> GltfNode(translation != 0) -> Mesh3d(IDENTITY)`
        // must resolve ancestor translations so it does NOT emit a false ExplodeAnimZeroPivots warning.
        let mut doc = TwinSceneDocument::default();
        doc.nodes.push(TwinSceneNode {
            id: "gltf-assy".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        });
        let anim = TwinSceneNode {
            id: "exp-assy".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "gltf-assy".to_owned(),
                explode_speed: 8.0,
                gather_speed: 8.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        doc.nodes.push(anim.clone());

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, step_explode_animations);

        let gltf_root = app
            .world_mut()
            .spawn(Transform::from_xyz(10.0, 0.0, 0.0))
            .id();
        let assy_root = app
            .world_mut()
            .spawn((Transform::IDENTITY, ChildOf(gltf_root)))
            .id();
        let node_left = app
            .world_mut()
            .spawn((Transform::from_xyz(-0.9, 0.0, 0.0), ChildOf(assy_root)))
            .id();
        let node_right = app
            .world_mut()
            .spawn((Transform::from_xyz(0.9, 0.0, 0.0), ChildOf(assy_root)))
            .id();
        let m_unit = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(0.5, 0.5, 0.5)));
        let mesh_left = app
            .world_mut()
            .spawn((
                Transform::IDENTITY,
                Mesh3d(m_unit.clone()),
                ChildOf(node_left),
            ))
            .id();
        let mesh_right = app
            .world_mut()
            .spawn((Transform::IDENTITY, Mesh3d(m_unit), ChildOf(node_right)))
            .id();

        let mut exp_ent = Entity::PLACEHOLDER;
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "gltf-assy", gltf_root);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                        exp_ent = reg
                            .get(0, "exp-assy")
                            .and_then(|r| r.root_entity)
                            .expect("exp-assy entity");
                    });
                });
            });
            app.world_mut().flush();
        }

        // First frame binds parts cleanly without false E6 diagnostic.
        app.update();
        let runner_a = app
            .world()
            .entity(exp_ent)
            .get::<super::ExplodeAnimationRunner>()
            .expect("runner");
        assert!(runner_a.bound);
        assert!(
            !runner_a.zero_pivots_detected,
            "parent GltfNode translations must clear zero_pivots_detected"
        );
        assert!(
            app.world_mut()
                .resource_mut::<FxDiagnostics>()
                .drain_pending_for_slot(0)
                .is_empty(),
            "unexpected zero-pivot diagnostic for Bevy glTF node hierarchy"
        );

        // Left click explodes mesh_left outward (-x) and mesh_right outward (+x).
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("gltf-assy".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let x_left = app
            .world()
            .entity(mesh_left)
            .get::<Transform>()
            .unwrap()
            .translation
            .x;
        let x_right = app
            .world()
            .entity(mesh_right)
            .get::<Transform>()
            .unwrap()
            .translation
            .x;
        assert!(
            x_left < -0.5,
            "expected mesh_left exploded along -X, got {x_left}"
        );
        assert!(
            x_right > 0.5,
            "expected mesh_right exploded along +X, got {x_right}"
        );

        // Case B: True zero-pivot glTF re-emits ExplodeAnimZeroPivots when left-clicked
        // after initial bind diagnostics were drained (Edit -> Preview transition).
        let mut m_off1 = Mesh::from(Cuboid::new(0.5, 0.5, 0.5));
        m_off1.translate_by(Vec3::new(-1.2, 0.0, 0.0));
        let mut m_off2 = Mesh::from(Cuboid::new(0.5, 0.5, 0.5));
        m_off2.translate_by(Vec3::new(1.2, 0.0, 0.0));
        let hm1 = app.world_mut().resource_mut::<Assets<Mesh>>().add(m_off1);
        let hm2 = app.world_mut().resource_mut::<Assets<Mesh>>().add(m_off2);

        let z_root = app.world_mut().spawn(Transform::IDENTITY).id();
        let zn1 = app
            .world_mut()
            .spawn((Transform::IDENTITY, ChildOf(z_root)))
            .id();
        let zn2 = app
            .world_mut()
            .spawn((Transform::IDENTITY, ChildOf(z_root)))
            .id();
        app.world_mut()
            .spawn((Transform::IDENTITY, Mesh3d(hm1), ChildOf(zn1)));
        app.world_mut()
            .spawn((Transform::IDENTITY, Mesh3d(hm2), ChildOf(zn2)));

        let mut z_doc = TwinSceneDocument::default();
        z_doc.nodes.push(TwinSceneNode {
            id: "gltf-zero".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        });
        let z_anim = TwinSceneNode {
            id: "exp-zero".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "gltf-zero".to_owned(),
                explode_speed: 6.0,
                gather_speed: 6.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        z_doc.nodes.push(z_anim.clone());
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(1, "gltf-zero", z_root);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 1,
                            render_layer: RenderLayers::layer(1),
                            node: &z_anim,
                            twin_doc: &z_doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }
        app.update();
        let initial_drained = app
            .world_mut()
            .resource_mut::<FxDiagnostics>()
            .drain_pending_for_slot(1);
        assert!(
            initial_drained
                .iter()
                .any(|d| d.code == FxDiagnosticCode::ExplodeAnimZeroPivots)
        );
        // Simulate Preview click after Edit drained initial diagnostics.
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(1, Some("gltf-zero".to_owned()));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(1);
        let click_drained = app
            .world_mut()
            .resource_mut::<FxDiagnostics>()
            .drain_pending_for_slot(1);
        assert!(
            click_drained
                .iter()
                .any(|d| d.code == FxDiagnosticCode::ExplodeAnimZeroPivots),
            "expected ExplodeAnimZeroPivots re-emitted on click in preview"
        );
    }

    #[test]
    fn explode_ext_uses_fragment_bindings_and_ignores_single_fragment_target() {
        use digitaltwin_scene::TwinExplodeAnimationExt;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_explode_animations);

        let e_single = app
            .world_mut()
            .spawn((Transform::from_xyz(1.0, 2.0, 3.0), Mesh3d::default()))
            .id();
        let explode_node = TwinSceneNode {
            id: "boom-single".to_owned(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-1".into(),
                explode_speed: 5.0,
                gather_speed: 5.0,
                distance_factor: 2.0,
                ext: Box::new(TwinExplodeAnimationExt {
                    fragment_bindings: vec!["only-part".into()],
                    explode_easing_name: "Cubic.easeOut".into(),
                    gather_easing_name: "Cubic.easeIn".into(),
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "grp-1".into(),
                    kind: TwinNodeKind::TransformGroup,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "only-part".into(),
                    parent_id: Some("grp-1".into()),
                    kind: TwinNodeKind::Primitive,
                    ..TwinSceneNode::default()
                },
                explode_node.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "only-part", e_single);
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &explode_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("only-part".into()));
        app.update();

        let tf = *app.world().entity(e_single).get::<Transform>().unwrap();
        assert!(tf.translation.distance(Vec3::new(1.0, 2.0, 3.0)) < 1e-4);
    }

    #[test]
    fn collect_group_children_skips_expanded_gltf_metadata_proxies_for_binding_while_keeping_triggers()
     {
        use digitaltwin_scene::TwinPropValue;

        let gltf_root = TwinSceneNode {
            id: "gltf-1".into(),
            name: "Assembly".into(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };
        let mut sub_grp = TwinSceneNode {
            id: "sub-grp".into(),
            parent_id: Some("gltf-1".into()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        sub_grp
            .extra_props
            .insert("gltfSubGroup".into(), TwinPropValue::Bool(true));
        sub_grp
            .extra_props
            .insert("gltfRootId".into(), TwinPropValue::Str("gltf-1".into()));

        let mut sub_mesh = TwinSceneNode {
            id: "sub-mesh".into(),
            parent_id: Some("sub-grp".into()),
            kind: TwinNodeKind::Primitive,
            ..TwinSceneNode::default()
        };
        sub_mesh
            .extra_props
            .insert("gltfSubMesh".into(), TwinPropValue::Bool(true));
        sub_mesh
            .extra_props
            .insert("gltfRootId".into(), TwinPropValue::Str("gltf-1".into()));

        let mut src_grp = TwinSceneNode {
            id: "src-grp".into(),
            parent_id: Some("gltf-1".into()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        src_grp.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("source-mesh-group".into()),
        );
        src_grp
            .extra_props
            .insert("gltfRootId".into(), TwinPropValue::Str("gltf-1".into()));

        let doc = TwinSceneDocument {
            nodes: vec![gltf_root, sub_grp, sub_mesh, src_grp],
            ..TwinSceneDocument::default()
        };
        let (direct, triggers, gltfs) = super::collect_group_children(&doc, "gltf-1");
        assert!(
            direct.is_empty(),
            "expanded GLTF metadata proxies must not shadow real Bevy glTF mesh descendants, got {direct:?}"
        );
        assert!(triggers.contains("gltf-1"));
        assert!(triggers.contains("sub-grp"));
        assert!(triggers.contains("sub-mesh"));
        assert!(triggers.contains("src-grp"));
        assert!(gltfs.contains("gltf-1"));
    }

    #[test]
    fn explode_skips_gltf_metadata_proxy_fragment_bindings_and_moves_real_meshes() {
        use digitaltwin_scene::{TwinExplodeAnimationExt, TwinPropValue};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_explode_animations);

        let mesh_handle = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(0.4, 0.4, 0.4));

        // Spawn glTF root + real Mesh3d descendants at distinct translations AND empty proxy nodes at (0,0,0)
        let gltf_root_ent = app
            .world_mut()
            .spawn((Transform::IDENTITY, GlobalTransform::IDENTITY))
            .id();
        let mesh_left_ent = app
            .world_mut()
            .spawn((
                Transform::from_translation(Vec3::new(-1.0, 0.0, 0.0)),
                GlobalTransform::default(),
                Mesh3d(mesh_handle.clone()),
                ChildOf(gltf_root_ent),
            ))
            .id();
        let mesh_right_ent = app
            .world_mut()
            .spawn((
                Transform::from_translation(Vec3::new(1.0, 0.0, 0.0)),
                GlobalTransform::default(),
                Mesh3d(mesh_handle),
                ChildOf(gltf_root_ent),
            ))
            .id();
        let proxy_src_ent = app
            .world_mut()
            .spawn((
                Transform::IDENTITY,
                GlobalTransform::IDENTITY,
                ChildOf(gltf_root_ent),
            ))
            .id();
        let proxy_sub_ent = app
            .world_mut()
            .spawn((
                Transform::IDENTITY,
                GlobalTransform::IDENTITY,
                ChildOf(gltf_root_ent),
            ))
            .id();

        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.register_root(0, "gltf-assy", gltf_root_ent);
            reg.register_root(0, "src-grp", proxy_src_ent);
            reg.register_root(0, "sub-grp", proxy_sub_ent);
        }

        let gltf_root_node = TwinSceneNode {
            id: "gltf-assy".into(),
            name: "Assembly".into(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };
        let mut src_grp = TwinSceneNode {
            id: "src-grp".into(),
            parent_id: Some("gltf-assy".into()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        src_grp.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("source-mesh-group".into()),
        );
        src_grp
            .extra_props
            .insert("gltfRootId".into(), TwinPropValue::Str("gltf-assy".into()));

        let mut sub_grp = TwinSceneNode {
            id: "sub-grp".into(),
            parent_id: Some("gltf-assy".into()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        sub_grp
            .extra_props
            .insert("gltfSubGroup".into(), TwinPropValue::Bool(true));
        sub_grp
            .extra_props
            .insert("gltfRootId".into(), TwinPropValue::Str("gltf-assy".into()));

        let explode_node = TwinSceneNode {
            id: "exp-1".into(),
            parent_id: Some("gltf-assy".into()),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "gltf-assy".into(),
                explode_speed: 20.0,
                gather_speed: 20.0,
                distance_factor: 2.0,
                ext: Box::new(TwinExplodeAnimationExt {
                    fragment_bindings: vec!["src-grp".into(), "sub-grp".into()],
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![gltf_root_node, src_grp, sub_grp, explode_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &explode_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: Some(gltf_root_ent),
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        // Must bind the 2 real Mesh3d entities without false ExplodeAnimZeroPivots
        let diags = &app.world().resource::<FxDiagnostics>().entries;
        assert!(
            !diags
                .iter()
                .any(|d| d.code == FxDiagnosticCode::ExplodeAnimZeroPivots),
            "non-zero glTF assembly must not emit ExplodeAnimZeroPivots: {diags:?}"
        );

        // Left-clicking the glTF assembly must move the real Mesh3d parts outward
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("gltf-assy".into()));
        for _ in 0..8 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let left_pos = app
            .world()
            .entity(mesh_left_ent)
            .get::<Transform>()
            .unwrap()
            .translation;
        let right_pos = app
            .world()
            .entity(mesh_right_ent)
            .get::<Transform>()
            .unwrap()
            .translation;
        assert!(
            left_pos.x < -1.5 && right_pos.x > 1.5,
            "expected real Mesh3d parts to explode outward, got left={left_pos:?} right={right_pos:?}"
        );

        // Right-clicking must gather them back to rest positions
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        for _ in 0..12 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let left_rest = app
            .world()
            .entity(mesh_left_ent)
            .get::<Transform>()
            .unwrap()
            .translation;
        let right_rest = app
            .world()
            .entity(mesh_right_ent)
            .get::<Transform>()
            .unwrap()
            .translation;
        assert!(
            left_rest.distance(Vec3::new(-1.0, 0.0, 0.0)) < 1e-3
                && right_rest.distance(Vec3::new(1.0, 0.0, 0.0)) < 1e-3,
            "expected real Mesh3d parts to reassemble on right-click, got left={left_rest:?} right={right_rest:?}"
        );
    }

    #[test]
    fn explode_filters_partial_gltf_submesh_fragment_bindings_by_name() {
        use bevy::gltf::GltfMeshName;
        use digitaltwin_scene::{TwinExplodeAnimationExt, TwinPropValue};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_explode_animations);

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(0.4, 0.4, 0.4));

        let gltf_root = app
            .world_mut()
            .spawn((Transform::IDENTITY, GlobalTransform::IDENTITY))
            .id();
        let make_part = |app: &mut App, name: &str, pos: Vec3| {
            let node_ent = app
                .world_mut()
                .spawn((
                    Name::new(name.to_owned()),
                    Transform::from_translation(pos),
                    ChildOf(gltf_root),
                ))
                .id();
            app.world_mut()
                .spawn((
                    GltfMeshName(name.to_owned()),
                    Transform::IDENTITY,
                    Mesh3d(mesh_h.clone()),
                    ChildOf(node_ent),
                ))
                .id()
        };
        let mesh_left = make_part(&mut app, "PartLeft", Vec3::new(-2.0, 0.0, 0.0));
        let mesh_right = make_part(&mut app, "PartRight", Vec3::new(2.0, 0.0, 0.0));
        let mesh_top = make_part(&mut app, "PartTop", Vec3::new(0.0, 2.0, 0.0));
        let mesh_bottom = make_part(&mut app, "PartBottom", Vec3::new(0.0, -2.0, 0.0));

        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "gltf-4part", gltf_root);

        let make_proxy = |id: &str, mesh_name: &str| {
            let mut n = TwinSceneNode {
                id: id.to_owned(),
                name: mesh_name.to_owned(),
                parent_id: Some("gltf-4part".to_owned()),
                kind: TwinNodeKind::Primitive,
                ..TwinSceneNode::default()
            };
            n.extra_props
                .insert("gltfSubMesh".into(), TwinPropValue::Bool(true));
            n.extra_props
                .insert("gltfRootId".into(), TwinPropValue::Str("gltf-4part".into()));
            n.extra_props.insert(
                "gltfMeshName".into(),
                TwinPropValue::Str(mesh_name.to_owned()),
            );
            n
        };

        let explode_node = TwinSceneNode {
            id: "exp-subset".into(),
            parent_id: Some("gltf-4part".into()),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "gltf-4part".into(),
                explode_speed: 20.0,
                gather_speed: 20.0,
                distance_factor: 2.0,
                ext: Box::new(TwinExplodeAnimationExt {
                    fragment_bindings: vec!["sub-left".into(), "sub-right".into()],
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "gltf-4part".into(),
                    name: "FourPartAssembly".into(),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    ..TwinSceneNode::default()
                },
                make_proxy("sub-left", "PartLeft"),
                make_proxy("sub-right", "PartRight"),
                make_proxy("sub-top", "PartTop"),
                make_proxy("sub-bottom", "PartBottom"),
                explode_node.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &explode_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: Some(gltf_root),
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("gltf-4part".into()));
        for _ in 0..8 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }

        let left_t = app
            .world()
            .entity(mesh_left)
            .get::<Transform>()
            .unwrap()
            .translation;
        let right_t = app
            .world()
            .entity(mesh_right)
            .get::<Transform>()
            .unwrap()
            .translation;
        let top_t = app
            .world()
            .entity(mesh_top)
            .get::<Transform>()
            .unwrap()
            .translation;
        let bottom_t = app
            .world()
            .entity(mesh_bottom)
            .get::<Transform>()
            .unwrap()
            .translation;
        assert!(
            left_t.x < -1.0 && right_t.x > 1.0,
            "bound sub-meshes PartLeft/PartRight must explode, got left={left_t:?} right={right_t:?}"
        );
        assert!(
            top_t.length() < 1e-4 && bottom_t.length() < 1e-4,
            "unbound sub-meshes PartTop/PartBottom must remain stationary, got top={top_t:?} bottom={bottom_t:?}"
        );
    }

    #[test]
    fn explode_honors_partial_transform_group_fragment_bindings() {
        use digitaltwin_scene::TwinExplodeAnimationExt;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.05),
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<FxDiagnostics>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_explode_animations);

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(0.5, 0.5, 0.5));
        let e1 = app
            .world_mut()
            .spawn((Transform::from_xyz(-2.0, 0.0, 0.0), Mesh3d(mesh_h.clone())))
            .id();
        let e2 = app
            .world_mut()
            .spawn((Transform::from_xyz(2.0, 0.0, 0.0), Mesh3d(mesh_h.clone())))
            .id();
        let e3 = app
            .world_mut()
            .spawn((Transform::from_xyz(0.0, 3.0, 0.0), Mesh3d(mesh_h)))
            .id();

        let explode_node = TwinSceneNode {
            id: "exp-prim-sub".into(),
            kind: TwinNodeKind::ExplodeAnimation,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "grp-3".into(),
                explode_speed: 20.0,
                gather_speed: 20.0,
                distance_factor: 2.0,
                ext: Box::new(TwinExplodeAnimationExt {
                    fragment_bindings: vec!["p1".into(), "p2".into()],
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "grp-3".into(),
                    kind: TwinNodeKind::TransformGroup,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "p1".into(),
                    parent_id: Some("grp-3".into()),
                    kind: TwinNodeKind::Primitive,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "p2".into(),
                    parent_id: Some("grp-3".into()),
                    kind: TwinNodeKind::Primitive,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "p3".into(),
                    parent_id: Some("grp-3".into()),
                    kind: TwinNodeKind::Primitive,
                    ..TwinSceneNode::default()
                },
                explode_node.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "p1", e1);
                        reg.register_root(0, "p2", e2);
                        reg.register_root(0, "p3", e3);
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &explode_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: false,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_explode_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("grp-3".into()));
        for _ in 0..8 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let p1_pos = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation;
        let p2_pos = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation;
        let p3_pos = app
            .world()
            .entity(e3)
            .get::<Transform>()
            .unwrap()
            .translation;
        assert!(
            p1_pos.x < -3.0 && p2_pos.x > 3.0,
            "p1/p2 must explode, got p1={p1_pos:?} p2={p2_pos:?}"
        );
        assert!(
            p3_pos.distance(Vec3::new(0.0, 3.0, 0.0)) < 1e-4,
            "unbound p3 must stay stationary, got {p3_pos:?}"
        );
    }
}
