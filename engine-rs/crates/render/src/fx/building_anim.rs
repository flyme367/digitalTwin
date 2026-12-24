//! Building floor expand/collapse & VerticalLift/DrawerPull selection animation (`F14.3`).

use std::collections::VecDeque;

use bevy::ecs::system::SystemParam;
use bevy::gltf::GltfMeshName;
use bevy::platform::collections::{HashMap, HashSet};
use bevy::prelude::*;
use digitaltwin_scene::{
    TwinEasingKind, TwinLayerSelectAnimMode, TwinNodeKind, TwinNodePayload, TwinPropValue,
    TwinSceneDocument, TwinSceneNode,
};

use crate::{
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

use super::{
    FxDiagnosticCode, FxDiagnostics, FxInteractionSignals,
    explode_anim::{collect_proxy_gltf_names, is_gltf_metadata_proxy, resolve_proxy_gltf_root_id},
    prop_bool, prop_f32, prop_int, prop_str,
};

#[derive(Debug, Clone)]
struct FollowMarkerTarget {
    node_id: String,
    translate_entity: bool,
    bounds_keys: Vec<String>,
}

#[derive(Debug, Clone)]
struct FloorTarget {
    member_ids: Vec<String>,
    match_ids: HashSet<String>,
    follow_markers: Vec<FollowMarkerTarget>,
    base_order_y: f32,
    /// Optional explicit un-animated rest positions (e.g. `basePosition` from practice templates)
    /// so pre-expanded/pulled template nodes never double-offset and collapse back to true rest.
    rest_positions: HashMap<String, Vec3>,
    base_translations: HashMap<String, Vec3>,
    base_bounds_centers: HashMap<String, [f32; 3]>,
    saved_emissive: HashMap<AssetId<StandardMaterial>, LinearRgba>,
    /// Per-floor normalized selection animation progress (`0..1`) so switching across 3+ floors,
    /// re-selecting a retracting floor, or switching VerticalLift floors never snaps or dips.
    anim_t: f32,
    /// Populated when this floor's member node is an expanded glTF metadata proxy whose
    /// real geometry lives inside an ancestor `GltfModel` `SceneRoot`.
    gltf_root_id: Option<String>,
    /// Allowed Bevy `Name` / `GltfMeshName` values identifying this floor inside `gltf_root_id`.
    gltf_node_names: HashSet<String>,
    /// Lazily bound top-most Bevy glTF entities + accumulated parent transforms relative to root.
    resolved_gltf_entities: Vec<(Entity, Transform)>,
    /// Rest local translations of `resolved_gltf_entities`.
    resolved_gltf_base_translations: HashMap<Entity, Vec3>,
    /// True once `resolved_gltf_entities` has been resolved after the async glTF scene spawned.
    gltf_bound: bool,
}

fn extract_node_rest_position(node: &TwinSceneNode) -> Option<Vec3> {
    for key in ["basePosition", "base-position", "base_position"] {
        match node.extra_props.get(key) {
            Some(TwinPropValue::Vec3(v)) => {
                let p = Vec3::from_array(*v);
                if p.is_finite() {
                    return Some(p);
                }
            }
            Some(TwinPropValue::FloatList(items)) if items.len() >= 3 => {
                let p = Vec3::new(items[0] as f32, items[1] as f32, items[2] as f32);
                if p.is_finite() {
                    return Some(p);
                }
            }
            _ => {}
        }
    }
    None
}

fn collect_member_rest_positions(nodes: &[&TwinSceneNode]) -> HashMap<String, Vec3> {
    let mut map = HashMap::new();
    for &node in nodes {
        if let Some(pos) = extract_node_rest_position(node) {
            map.insert(node.id.clone(), pos);
        }
    }
    map
}

/// Active building-floor animation controller (`F14.3`).
#[derive(Component, Debug, Clone)]
pub struct BuildingAnimationRunner {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Animation node ID.
    pub node_id: String,
    /// Target building root node ID or name prefix (`楼栋>楼层>物体`).
    pub target_building_id: String,
    /// Ordered floor entries (bottom to top).
    floors: Vec<FloorTarget>,
    /// Whether the layer animation controller is enabled (`enable`).
    pub enable: bool,
    /// Whether clicking the building or floors triggers transitions (`allowClick`).
    pub allow_click: bool,
    /// Whether per-floor selection lift/drawer animation is enabled (`clickAnimEnabled`).
    pub click_anim_enabled: bool,
    /// Speed to expand floors vertically.
    pub expand_speed: f32,
    /// Speed to collapse floors.
    pub collapse_speed: f32,
    /// Distance added between floors when expanded.
    pub expand_distance: f32,
    /// Selection animation mode (`VerticalLift` or `DrawerPull`).
    pub select_mode: TwinLayerSelectAnimMode,
    /// Selection animation speed.
    pub select_speed: f32,
    /// Reset animation speed (`right-click`).
    pub reset_speed: f32,
    /// Easing curve.
    pub easing: TwinEasingKind,
    /// Selection lift or drawer pull distance in meters.
    pub select_distance: f32,
    /// 2D horizontal pull vector `[x, z]` in meters for `DrawerPull`.
    pub pull_distance_xz: [f32; 2],
    /// Named easing for vertical lift (`liftEasingName`).
    pub lift_easing_name: String,
    /// Named easing for drawer pull out (`pullEasingName`).
    pub pull_easing_name: String,
    /// Named easing for drawer push back (`pushEasingName`).
    pub push_easing_name: String,
    /// Current normalized expand state (`0..1`).
    pub expand_t: f32,
    /// Target expand state (`0.0` or `1.0`).
    pub target_expand: f32,
    /// Currently selected floor index.
    pub selected_floor: Option<usize>,
    /// Current normalized selection animation progress (`0..1`).
    pub select_t: f32,
    /// Target selection progress (`0.0` or `1.0`).
    pub target_select: f32,
    /// Previously selected floor index smoothly retracting (`push_easing_name` / `reset_speed`)
    /// when the user switches directly from one floor to another.
    pub previous_floor: Option<usize>,
    /// Normalized retraction progress (`0..1`) of `previous_floor`.
    pub prev_select_t: f32,
}

/// Evaluates [`TwinEasingKind`] at normalized progress `t` in `[0.0, 1.0]`.
#[must_use]
pub fn eval_easing(kind: TwinEasingKind, t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    match kind {
        TwinEasingKind::None => x,
        TwinEasingKind::ExpIn => {
            if x <= 0.0 {
                0.0
            } else {
                2.0_f32.powf(10.0 * (x - 1.0))
            }
        }
        TwinEasingKind::ExpOut => {
            if x >= 1.0 {
                1.0
            } else {
                1.0 - 2.0_f32.powf(-10.0 * x)
            }
        }
        TwinEasingKind::ExpInOut => {
            if x <= 0.0 {
                0.0
            } else if x >= 1.0 {
                1.0
            } else if x < 0.5 {
                0.5 * 2.0_f32.powf(20.0 * x - 10.0)
            } else {
                0.5 * (2.0 - 2.0_f32.powf(-20.0 * x + 10.0))
            }
        }
    }
}

fn collect_descendant_ids(doc: &TwinSceneDocument, root_id: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    set.insert(root_id.to_owned());
    let mut queue = vec![root_id.to_owned()];
    while let Some(cur) = queue.pop() {
        for n in &doc.nodes {
            if n.parent_id.as_deref() == Some(cur.as_str()) && set.insert(n.id.clone()) {
                queue.push(n.id.clone());
            }
        }
    }
    set
}

fn extract_floor_gltf_proxy_info(
    member_nodes: &[&TwinSceneNode],
    doc: &TwinSceneDocument,
) -> (Option<String>, HashSet<String>) {
    let mut gltf_root_id: Option<String> = None;
    let mut names: HashSet<String> = HashSet::new();
    for &node in member_nodes {
        if is_gltf_metadata_proxy(node) {
            if gltf_root_id.is_none() {
                gltf_root_id = resolve_proxy_gltf_root_id(doc, node);
            }
            collect_proxy_gltf_names(doc, &node.id, &mut names);
        }
    }
    (gltf_root_id, names)
}

fn resolve_building_floors(target_building_id: &str, doc: &TwinSceneDocument) -> Vec<FloorTarget> {
    let building_node = doc
        .nodes
        .iter()
        .find(|n| n.id == target_building_id || n.name == target_building_id);
    let building_id = building_node.map_or(target_building_id, |n| n.id.as_str());
    let building_name = building_node.map_or(target_building_id, |n| n.name.as_str());

    let mut direct_children: Vec<&TwinSceneNode> = doc
        .nodes
        .iter()
        .filter(|n| n.parent_id.as_deref() == Some(building_id) && !super::is_non_mesh_fx_child(n))
        .collect();

    // Unwrap single-wrapper `gltfSubGroup` containers inside imported `GltfModel` buildings
    // (e.g. `OfficeTower (gltfModel)` -> `BuildingRoot (gltfSubGroup)` -> `Floor1/Floor2/Floor3`).
    if building_node.is_some_and(|n| n.kind == TwinNodeKind::GltfModel)
        && direct_children.len() == 1
    {
        let mut current_wrapper = direct_children[0];
        for _ in 0..4 {
            if !prop_bool(current_wrapper, &["gltfSubGroup"], false) {
                break;
            }
            let nested: Vec<&TwinSceneNode> = doc
                .nodes
                .iter()
                .filter(|n| {
                    n.parent_id.as_deref() == Some(current_wrapper.id.as_str())
                        && !super::is_non_mesh_fx_child(n)
                })
                .collect();
            if nested.len() > 1 {
                direct_children = nested;
                break;
            }
            if nested.len() == 1 {
                current_wrapper = nested[0];
            } else {
                break;
            }
        }
    }

    let building_prefix = (!building_name.is_empty()).then(|| format!("{building_name}>"));

    // Detect `Building>Floor>Object` siblings attached directly under the building (or flat in `doc.nodes`)
    // without an intermediate `Floor` parent entity.
    if !direct_children.is_empty() {
        let all_three_level_prefixed = building_prefix.as_ref().is_some_and(|prefix| {
            direct_children.iter().all(|n| {
                n.name
                    .strip_prefix(prefix)
                    .is_some_and(|rest| rest.contains('>'))
            })
        });
        if !all_three_level_prefixed {
            let mut floors = direct_children;
            floors.sort_by(|a, b| {
                a.position[1]
                    .partial_cmp(&b.position[1])
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.name.cmp(&b.name))
            });
            return floors
                .into_iter()
                .map(|f| {
                    let mut match_ids = collect_descendant_ids(doc, &f.id);
                    if let Some(prefix) = &building_prefix {
                        let floor_seg = f
                            .name
                            .strip_prefix(prefix)
                            .unwrap_or(&f.name)
                            .split('>')
                            .next()
                            .unwrap_or(&f.name);
                        let floor_prefix = format!("{prefix}{floor_seg}>");
                        for n in &doc.nodes {
                            if n.name.starts_with(&floor_prefix) {
                                match_ids.insert(n.id.clone());
                            }
                        }
                    }
                    let (gltf_root_id, gltf_node_names) = extract_floor_gltf_proxy_info(&[f], doc);
                    FloorTarget {
                        member_ids: vec![f.id.clone()],
                        match_ids,
                        follow_markers: Vec::new(),
                        base_order_y: f.position[1],
                        rest_positions: collect_member_rest_positions(&[f]),
                        base_translations: HashMap::new(),
                        base_bounds_centers: HashMap::new(),
                        saved_emissive: HashMap::new(),
                        anim_t: 0.0,
                        gltf_root_id,
                        gltf_node_names,
                        resolved_gltf_entities: Vec::new(),
                        resolved_gltf_base_translations: HashMap::new(),
                        gltf_bound: false,
                    }
                })
                .collect();
        }
    }

    let Some(prefix) = building_prefix else {
        return Vec::new();
    };
    let candidate_owned: Vec<&TwinSceneNode>;
    let candidates: &[&TwinSceneNode] = if direct_children.is_empty() {
        candidate_owned = doc
            .nodes
            .iter()
            .filter(|n| n.name.starts_with(&prefix))
            .collect();
        &candidate_owned
    } else {
        &direct_children
    };

    struct GroupedFloor<'a> {
        floor_seg: String,
        explicit_floor: Option<&'a TwinSceneNode>,
        members: Vec<&'a TwinSceneNode>,
        min_y: f32,
    }

    let mut groups: HashMap<String, GroupedFloor<'_>> = HashMap::new();
    for &n in candidates {
        let Some(rest) = n.name.strip_prefix(&prefix) else {
            continue;
        };
        let floor_seg = rest.split('>').next().unwrap_or(rest).trim();
        if floor_seg.is_empty() {
            continue;
        }
        let group = groups
            .entry(floor_seg.to_owned())
            .or_insert_with(|| GroupedFloor {
                floor_seg: floor_seg.to_owned(),
                explicit_floor: None,
                members: Vec::new(),
                min_y: n.position[1],
            });
        if !rest.contains('>') {
            group.explicit_floor = Some(n);
            group.min_y = n.position[1];
        } else {
            group.min_y = group.min_y.min(n.position[1]);
        }
        group.members.push(n);
    }

    let mut ordered: Vec<GroupedFloor<'_>> = groups.into_values().collect();
    ordered.sort_by(|a, b| {
        a.min_y
            .partial_cmp(&b.min_y)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.floor_seg.cmp(&b.floor_seg))
    });

    ordered
        .into_iter()
        .map(|g| {
            let member_nodes: Vec<&TwinSceneNode> = match g.explicit_floor {
                Some(floor_node) => vec![floor_node],
                None => g.members.clone(),
            };
            let member_ids: Vec<String> = member_nodes.iter().map(|n| n.id.clone()).collect();
            let mut match_ids = HashSet::new();
            for m in &g.members {
                match_ids.extend(collect_descendant_ids(doc, &m.id));
            }
            let floor_prefix = format!("{prefix}{}>", g.floor_seg);
            for n in &doc.nodes {
                if n.name.starts_with(&floor_prefix) {
                    match_ids.insert(n.id.clone());
                }
            }
            let (gltf_root_id, gltf_node_names) = extract_floor_gltf_proxy_info(&member_nodes, doc);
            FloorTarget {
                member_ids,
                match_ids,
                follow_markers: Vec::new(),
                base_order_y: g.min_y,
                rest_positions: collect_member_rest_positions(&member_nodes),
                base_translations: HashMap::new(),
                base_bounds_centers: HashMap::new(),
                saved_emissive: HashMap::new(),
                anim_t: 0.0,
                gltf_root_id,
                gltf_node_names,
                resolved_gltf_entities: Vec::new(),
                resolved_gltf_base_translations: HashMap::new(),
                gltf_bound: false,
            }
        })
        .collect()
}

fn collect_marker_bounds_keys(node: &TwinSceneNode) -> Vec<String> {
    let mut keys = vec![node.id.clone(), format!("{}::{}-default", node.id, node.id)];
    if let Some(TwinNodePayload::Marker { items, .. }) = &node.payload {
        for item in items {
            let k = format!("{}::{}", node.id, item.key);
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
    }
    if let Some(k) = prop_str(node, &["mark-key", "key"]) {
        let item_k = format!("{}::{k}", node.id);
        if !keys.contains(&item_k) {
            keys.push(item_k);
        }
    }
    keys
}

fn attach_follow_target_markers(floors: &mut [FloorTarget], doc: &TwinSceneDocument) {
    if floors.is_empty() {
        return;
    }
    for node in &doc.nodes {
        let is_marker = node.kind == TwinNodeKind::Marker
            || matches!(node.payload, Some(TwinNodePayload::Marker { .. }));
        if !is_marker
            || !prop_bool(
                node,
                &["followTarget", "follow-target", "follow_target"],
                false,
            )
        {
            continue;
        }
        let Some(raw_target) = prop_str(
            node,
            &[
                "targetNodeId",
                "target-node-id",
                "target_node_id",
                "targetId",
                "target-id",
                "followTargetId",
            ],
        ) else {
            continue;
        };
        let resolved_target_id = doc
            .nodes
            .iter()
            .find(|n| n.id == raw_target || n.name == raw_target)
            .map_or(raw_target, |n| n.id.as_str());

        let Some(floor) = floors
            .iter_mut()
            .find(|f| f.match_ids.contains(resolved_target_id))
        else {
            continue;
        };

        let moved_by_parent = floor
            .member_ids
            .iter()
            .any(|mid| mid != &node.id && collect_descendant_ids(doc, mid).contains(&node.id));
        floor.follow_markers.push(FollowMarkerTarget {
            node_id: node.id.clone(),
            translate_entity: !moved_by_parent,
            bounds_keys: collect_marker_bounds_keys(node),
        });
    }
}

fn resolve_building_floors_with_bindings(
    target_building_id: &str,
    floor_bindings: &[String],
    doc: &TwinSceneDocument,
) -> Vec<FloorTarget> {
    if floor_bindings.is_empty() {
        return resolve_building_floors(target_building_id, doc);
    }
    let mut floors = Vec::new();
    let mut seen = HashSet::new();
    for raw_id in floor_bindings {
        let fid = raw_id.trim();
        if fid.is_empty() || !seen.insert(fid) {
            continue;
        }
        let Some(node) = doc
            .nodes
            .iter()
            .find(|n| n.id == fid && !super::is_non_mesh_fx_child(n))
        else {
            continue;
        };
        let (gltf_root_id, gltf_node_names) = extract_floor_gltf_proxy_info(&[node], doc);
        floors.push(FloorTarget {
            member_ids: vec![node.id.clone()],
            match_ids: collect_descendant_ids(doc, &node.id),
            follow_markers: Vec::new(),
            base_order_y: node.position[1],
            rest_positions: collect_member_rest_positions(&[node]),
            base_translations: HashMap::new(),
            base_bounds_centers: HashMap::new(),
            saved_emissive: HashMap::new(),
            anim_t: 0.0,
            gltf_root_id,
            gltf_node_names,
            resolved_gltf_entities: Vec::new(),
            resolved_gltf_base_translations: HashMap::new(),
            gltf_bound: false,
        });
    }
    floors
}

/// Spawns a [`BuildingAnimationRunner`] entity for a `LayerAnimation` node (`F14.3`).
pub fn spawn_layer_animation_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::LayerAnimation {
        target_building_id,
        expand_speed,
        collapse_speed,
        expand_distance,
        select_mode,
        select_speed,
        reset_speed,
        easing,
        select_distance,
        ext,
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let mut floors = resolve_building_floors_with_bindings(
        target_building_id,
        &ext.floor_bindings,
        ctx.twin_doc,
    );
    attach_follow_target_markers(&mut floors, ctx.twin_doc);
    let initially_expanded = prop_bool(
        ctx.node,
        &["initial-expand", "initialExpand", "expanded"],
        false,
    );
    let trigger_action = prop_str(ctx.node, &["fxTriggerAction"]).unwrap_or("");
    let enable = if trigger_action == "enable-layer-animation"
        || trigger_action == "recover-layer-animation"
    {
        true
    } else if trigger_action == "disable-layer-animation" {
        false
    } else if ctx.node.extra_props.contains_key("enable") {
        prop_bool(ctx.node, &["enable"], ext.enable)
    } else {
        ext.enable
    };
    let (init_expand_t, init_target_expand) = match trigger_action {
        "enable-layer-animation" => (0.0, 1.0),
        "recover-layer-animation" => (1.0, 0.0),
        "disable-layer-animation" => (0.0, 0.0),
        _ if ctx.node.extra_props.contains_key("previewProgress") => {
            let v = if enable {
                prop_f32(ctx.node, &["previewProgress"], 0.0).clamp(0.0, 1.0)
            } else {
                0.0
            };
            (v, v)
        }
        _ => {
            let v = if enable && initially_expanded {
                1.0
            } else {
                0.0
            };
            (v, v)
        }
    };
    let preview_floor_idx = prop_int(ctx.node, &["previewFloorIndex"], -1);
    let (init_selected_floor, init_select_t) = if enable
        && trigger_action.is_empty()
        && preview_floor_idx >= 0
        && (preview_floor_idx as usize) < floors.len()
    {
        (Some(preview_floor_idx as usize), 1.0)
    } else {
        (None, 0.0)
    };
    if let Some(sel_idx) = init_selected_floor
        && init_select_t > 0.0
    {
        let floors_len = floors.len();
        for (idx, floor) in floors.iter_mut().enumerate() {
            let active = match *select_mode {
                TwinLayerSelectAnimMode::VerticalLift => {
                    if sel_idx + 1 < floors_len {
                        idx > sel_idx
                    } else {
                        idx == sel_idx
                    }
                }
                TwinLayerSelectAnimMode::DrawerPull => idx == sel_idx,
            };
            if active {
                floor.anim_t = init_select_t;
            }
        }
    }
    let allow_click = if ctx.node.extra_props.contains_key("allowClick")
        || ctx.node.extra_props.contains_key("allow-click")
    {
        prop_bool(ctx.node, &["allowClick", "allow-click"], ext.allow_click)
    } else {
        ext.allow_click
    };
    let click_anim_enabled = if ctx.node.extra_props.contains_key("clickAnimEnabled")
        || ctx.node.extra_props.contains_key("click-anim-enabled")
    {
        prop_bool(
            ctx.node,
            &["clickAnimEnabled", "click-anim-enabled"],
            ext.click_anim_enabled,
        )
    } else {
        ext.click_anim_enabled
    };
    let has_custom_pull = (ext.pull_distance_xz[0] - 0.0).abs() > 1e-4
        || (ext.pull_distance_xz[1] - 6.0).abs() > 1e-4
        || ctx.node.extra_props.contains_key("pullDistanceXz")
        || ctx.node.extra_props.contains_key("pull-distance-xz")
        || (*select_distance - 20.0).abs() < 1e-4;
    let pull_distance_xz = if has_custom_pull {
        [
            if ext.pull_distance_xz[0].is_finite() {
                ext.pull_distance_xz[0]
            } else {
                0.0
            },
            if ext.pull_distance_xz[1].is_finite() {
                ext.pull_distance_xz[1]
            } else {
                6.0
            },
        ]
    } else {
        [
            0.0,
            if select_distance.is_finite() {
                *select_distance
            } else {
                6.0
            },
        ]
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
        BuildingAnimationRunner {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            target_building_id: target_building_id.clone(),
            floors,
            enable,
            allow_click,
            click_anim_enabled,
            expand_speed: expand_speed.max(0.1),
            collapse_speed: collapse_speed.max(0.1),
            expand_distance: *expand_distance,
            select_mode: *select_mode,
            select_speed: select_speed.max(0.1),
            reset_speed: reset_speed.max(0.1),
            easing: *easing,
            select_distance: *select_distance,
            pull_distance_xz,
            lift_easing_name: ext.lift_easing_name.clone(),
            pull_easing_name: ext.pull_easing_name.clone(),
            push_easing_name: ext.push_easing_name.clone(),
            expand_t: init_expand_t,
            target_expand: init_target_expand,
            selected_floor: init_selected_floor,
            select_t: init_select_t,
            target_select: init_select_t,
            previous_floor: None,
            prev_select_t: 0.0,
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

fn approach(current: f32, target: f32, speed: f32, dt: f32) -> f32 {
    if (current - target).abs() <= 1e-4 {
        return target;
    }
    let step = (speed * dt).max(0.0);
    if current < target {
        (current + step).min(target)
    } else {
        (current - step).max(target)
    }
}

fn transform_offset_into_parent_space(acc_parent_tf: Transform, offset: Vec3) -> Vec3 {
    let mat = acc_parent_tf.to_matrix();
    if mat.determinant().abs() > 1e-6 {
        mat.inverse().transform_vector3(offset)
    } else {
        acc_parent_tf.rotation.inverse() * offset
    }
}

fn gltf_root_has_mesh_descendant(
    root: Entity,
    children_q: &Query<&Children>,
    names_q: &Query<(Option<&Name>, Option<&GltfMeshName>, Option<&Mesh3d>)>,
) -> bool {
    matches!(names_q.get(root), Ok((_, _, Some(_))))
        || children_q
            .iter_descendants(root)
            .any(|desc| matches!(names_q.get(desc), Ok((_, _, Some(_)))))
}

fn try_bind_gltf_floor(
    slot: usize,
    floor: &mut FloorTarget,
    registry: &NodeVisualRegistry,
    children_q: &Query<&Children>,
    names_q: &Query<(Option<&Name>, Option<&GltfMeshName>, Option<&Mesh3d>)>,
    transforms_q: &Query<&mut Transform, Without<BuildingAnimationRunner>>,
) {
    if floor.gltf_bound {
        return;
    }
    let Some(gltf_root_id) = floor.gltf_root_id.as_deref() else {
        floor.gltf_bound = true;
        return;
    };
    let Some(gltf_root) = registry.get(slot, gltf_root_id).and_then(|r| r.root_entity) else {
        return;
    };
    if !gltf_root_has_mesh_descendant(gltf_root, children_q, names_q) {
        return;
    }

    let mut matched: Vec<(Entity, Transform)> = Vec::new();
    let mut seen: HashSet<Entity> = HashSet::new();
    let mut queue: VecDeque<(Entity, Transform)> = VecDeque::new();
    if let Ok(kids) = children_q.get(gltf_root) {
        for child in kids.iter() {
            queue.push_back((child, Transform::IDENTITY));
        }
    }

    while let Some((ent, acc_parent_tf)) = queue.pop_front() {
        let name_matches = names_q.get(ent).is_ok_and(|(name, mesh_name, _)| {
            name.is_some_and(|n| floor.gltf_node_names.contains(n.as_str().trim()))
                || mesh_name.is_some_and(|gn| floor.gltf_node_names.contains(gn.0.as_str().trim()))
        });
        if name_matches {
            // Only bind real glTF SceneRoot subtrees (entities that are or contain a Mesh3d),
            // never empty metadata proxy entities spawned as siblings under `gltf_root`.
            if gltf_root_has_mesh_descendant(ent, children_q, names_q) && seen.insert(ent) {
                matched.push((ent, acc_parent_tf));
            }
            continue;
        }
        let next_parent_tf = transforms_q
            .get(ent)
            .map_or(acc_parent_tf, |tf| acc_parent_tf.mul_transform(*tf));
        if let Ok(kids) = children_q.get(ent) {
            for child in kids.iter() {
                queue.push_back((child, next_parent_tf));
            }
        }
    }

    floor.resolved_gltf_entities = matched;
    floor.gltf_bound = true;
}

#[allow(clippy::too_many_arguments)]
fn apply_floor_offset(
    slot: usize,
    node_id: &str,
    translate_entity: bool,
    bounds_keys: &[String],
    offset: Vec3,
    rest_positions: Option<&HashMap<String, Vec3>>,
    base_translations: &mut HashMap<String, Vec3>,
    base_bounds_centers: &mut HashMap<String, [f32; 3]>,
    registry: &mut NodeVisualRegistry,
    transforms_q: &mut Query<&mut Transform, Without<BuildingAnimationRunner>>,
) {
    let mut initial_rest_delta = Vec3::ZERO;
    if translate_entity
        && let Some(entity) = registry.get(slot, node_id).and_then(|r| r.root_entity)
        && let Ok(mut tf) = transforms_q.get_mut(entity)
    {
        let base = if let Some(&cached) = base_translations.get(node_id) {
            cached
        } else {
            let resolved = rest_positions
                .and_then(|m| m.get(node_id).copied())
                .unwrap_or(tf.translation);
            initial_rest_delta = resolved - tf.translation;
            base_translations.insert(node_id.to_owned(), resolved);
            resolved
        };
        tf.translation = base + offset;
    }

    for bkey in bounds_keys {
        let base_center = if let Some(c) = base_bounds_centers.get(bkey).copied() {
            Some(c)
        } else if let Some(c) = registry
            .get(slot, bkey)
            .and_then(|r| r.world_bounds.map(|b| b.center))
        {
            let adjusted = [
                c[0] + initial_rest_delta.x,
                c[1] + initial_rest_delta.y,
                c[2] + initial_rest_delta.z,
            ];
            base_bounds_centers.insert(bkey.clone(), adjusted);
            Some(adjusted)
        } else {
            None
        };
        if let Some(base_center) = base_center {
            let existing_size = registry
                .get(slot, bkey)
                .and_then(|r| r.world_bounds)
                .map_or([1.0, 1.0, 1.0], |b| b.size);
            registry.set_world_bounds(
                slot,
                bkey,
                NodeWorldBounds {
                    center: [
                        base_center[0] + offset.x,
                        base_center[1] + offset.y,
                        base_center[2] + offset.z,
                    ],
                    size: existing_size,
                },
            );
        }
    }
}

/// Grouped ECS resources/queries for [`step_building_animations`].
#[derive(SystemParam)]
pub struct BuildingAnimParams<'w, 's> {
    time: Res<'w, Time>,
    signals: Option<Res<'w, FxInteractionSignals>>,
    registry: ResMut<'w, NodeVisualRegistry>,
    materials: Option<ResMut<'w, Assets<StandardMaterial>>>,
    diagnostics: Option<ResMut<'w, FxDiagnostics>>,
    children_q: Query<'w, 's, &'static Children>,
    names_q: Query<
        'w,
        's,
        (
            Option<&'static Name>,
            Option<&'static GltfMeshName>,
            Option<&'static Mesh3d>,
        ),
    >,
    runners_q: Query<'w, 's, &'static mut BuildingAnimationRunner>,
    transforms_q: Query<'w, 's, &'static mut Transform, Without<BuildingAnimationRunner>>,
}

/// Steps all active [`BuildingAnimationRunner`] entities in `PostUpdate`, reacting to stationary
/// left-clicks (floor selection) and right-clicks (reset) and updating `NodeWorldBounds`.
pub fn step_building_animations(mut params: BuildingAnimParams<'_, '_>) {
    let dt = params.time.delta_secs().min(0.1);
    for mut runner in &mut params.runners_q {
        if runner.floors.is_empty() {
            if let Some(diag) = params.diagnostics.as_deref_mut()
                && !diag.entries.iter().any(|d| {
                    d.node_id == runner.node_id && d.code == FxDiagnosticCode::BuildingAnimNoFloors
                })
            {
                diag.record(
                    runner.slot,
                    &runner.node_id,
                    FxDiagnosticCode::BuildingAnimNoFloors,
                    format!(
                        "LayerAnimation '{}' found no floor nodes under '{}'",
                        runner.node_id, runner.target_building_id
                    ),
                );
            }
            continue;
        }

        let slot = runner.slot;
        for floor in &mut runner.floors {
            if !floor.gltf_bound {
                try_bind_gltf_floor(
                    slot,
                    floor,
                    &params.registry,
                    &params.children_q,
                    &params.names_q,
                    &params.transforms_q,
                );
            }
        }

        if !runner.enable {
            runner.target_select = 0.0;
            runner.target_expand = 0.0;
        } else if let Some(sig) = params.signals.as_deref() {
            if sig.has_right_click(runner.slot) {
                runner.target_select = 0.0;
                runner.target_expand = 0.0;
            }
            if runner.allow_click {
                for hit_id in sig.left_clicks(runner.slot).iter().flatten() {
                    if hit_id == &runner.target_building_id {
                        runner.target_expand = if runner.target_expand > 0.5 { 0.0 } else { 1.0 };
                    } else if runner.click_anim_enabled
                        && let Some(idx) = runner
                            .floors
                            .iter()
                            .position(|f| f.match_ids.contains(hit_id))
                    {
                        if let Some(old_idx) = runner.selected_floor
                            && old_idx != idx
                            && runner.select_t > 1e-4
                        {
                            runner.previous_floor = Some(old_idx);
                            runner.prev_select_t = runner.select_t;
                            runner.select_t = 0.0;
                        }
                        runner.selected_floor = Some(idx);
                        runner.target_select = 1.0;
                    }
                }
            }
        }

        let exp_rate = if runner.target_expand > runner.expand_t {
            runner.expand_speed
        } else {
            runner.collapse_speed
        };
        runner.expand_t = approach(runner.expand_t, runner.target_expand, exp_rate * 0.25, dt);

        let eased_expand = eval_easing(runner.easing, runner.expand_t);
        let expand_distance = runner.expand_distance;
        let select_distance = runner.select_distance;
        let pull_distance_xz = runner.pull_distance_xz;
        let select_mode = runner.select_mode;
        let select_speed = runner.select_speed;
        let reset_speed = runner.reset_speed;
        let easing = runner.easing;
        let target_select = runner.target_select;
        let selected_floor = runner.selected_floor;
        let floors_len = runner.floors.len();
        let lift_easing_name = runner.lift_easing_name.clone();
        let pull_easing_name = runner.pull_easing_name.clone();
        let push_easing_name = runner.push_easing_name.clone();

        let mut any_floor_anim_active = false;
        for (idx, floor) in runner.floors.iter_mut().enumerate() {
            let _order = floor.base_order_y;
            let floor_active = target_select > 0.5
                && selected_floor.is_some_and(|sel_idx| match select_mode {
                    TwinLayerSelectAnimMode::VerticalLift => {
                        if sel_idx + 1 < floors_len {
                            idx > sel_idx
                        } else {
                            idx == sel_idx
                        }
                    }
                    TwinLayerSelectAnimMode::DrawerPull => idx == sel_idx,
                });
            let floor_target = if floor_active { 1.0 } else { 0.0 };
            let rate = if floor_target > floor.anim_t {
                select_speed
            } else {
                reset_speed
            };
            floor.anim_t = approach(floor.anim_t, floor_target, rate * 0.25, dt);
            if floor.anim_t > 1e-4 {
                any_floor_anim_active = true;
            }
            let floor_easing_name = match select_mode {
                TwinLayerSelectAnimMode::VerticalLift => lift_easing_name.as_str(),
                TwinLayerSelectAnimMode::DrawerPull => {
                    if floor_target >= 0.5 {
                        pull_easing_name.as_str()
                    } else {
                        push_easing_name.as_str()
                    }
                }
            };
            let eased_floor_t = super::eval_named_easing(floor_easing_name, easing, floor.anim_t);

            let mut offset = Vec3::new(0.0, idx as f32 * expand_distance * eased_expand, 0.0);
            match select_mode {
                TwinLayerSelectAnimMode::VerticalLift => {
                    if eased_floor_t > 0.0 {
                        offset.y += select_distance * eased_floor_t;
                    }
                }
                TwinLayerSelectAnimMode::DrawerPull => {
                    if eased_floor_t > 0.0 {
                        offset.x += pull_distance_xz[0] * eased_floor_t;
                        offset.z += pull_distance_xz[1] * eased_floor_t;
                    }
                }
            }

            let FloorTarget {
                member_ids,
                match_ids,
                follow_markers,
                rest_positions,
                base_translations,
                base_bounds_centers,
                saved_emissive,
                resolved_gltf_entities,
                resolved_gltf_base_translations,
                ..
            } = floor;

            let has_resolved_gltf = !resolved_gltf_entities.is_empty();
            if has_resolved_gltf {
                for &(ent, acc_parent_tf) in resolved_gltf_entities.iter() {
                    if let Ok(mut tf) = params.transforms_q.get_mut(ent) {
                        let base = *resolved_gltf_base_translations
                            .entry(ent)
                            .or_insert(tf.translation);
                        let local_offset =
                            transform_offset_into_parent_space(acc_parent_tf, offset);
                        tf.translation = base + local_offset;
                    }
                }
            }

            for member_id in member_ids.iter() {
                apply_floor_offset(
                    slot,
                    member_id,
                    !has_resolved_gltf,
                    std::slice::from_ref(member_id),
                    offset,
                    Some(rest_positions),
                    base_translations,
                    base_bounds_centers,
                    &mut params.registry,
                    &mut params.transforms_q,
                );
            }

            if let Some(mats) = params.materials.as_deref_mut() {
                let focus_weight = if selected_floor == Some(idx) {
                    if select_mode == TwinLayerSelectAnimMode::DrawerPull {
                        eased_floor_t.clamp(0.0, 1.0)
                    } else if target_select > 0.5 {
                        1.0
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };
                if focus_weight > 0.01 {
                    for mid in match_ids.iter() {
                        if let Some(rec) = params.registry.get(slot, mid) {
                            for mh in &rec.material_handles {
                                if let Some(mut mat) = mats.get_mut(mh) {
                                    let base_em =
                                        *saved_emissive.entry(mh.id()).or_insert(mat.emissive);
                                    mat.emissive = LinearRgba::new(
                                        base_em.red + 0.05 * focus_weight,
                                        base_em.green + 0.16 * focus_weight,
                                        base_em.blue + 0.24 * focus_weight,
                                        base_em.alpha,
                                    );
                                }
                            }
                        }
                    }
                } else if !saved_emissive.is_empty() {
                    for (asset_id, orig_em) in saved_emissive.drain() {
                        if let Some(mut mat) = mats.get_mut(asset_id) {
                            mat.emissive = orig_em;
                        }
                    }
                }
            }

            for marker in follow_markers.iter() {
                apply_floor_offset(
                    slot,
                    &marker.node_id,
                    marker.translate_entity,
                    &marker.bounds_keys,
                    offset,
                    None,
                    base_translations,
                    base_bounds_centers,
                    &mut params.registry,
                    &mut params.transforms_q,
                );
            }
        }

        // Keep summary runner fields synchronized with per-floor `anim_t` state.
        let sel_rate = if runner.target_select > runner.select_t {
            runner.select_speed
        } else {
            runner.reset_speed
        };
        runner.select_t = if let Some(sel_idx) = runner.selected_floor {
            match select_mode {
                TwinLayerSelectAnimMode::DrawerPull => runner.floors[sel_idx].anim_t,
                TwinLayerSelectAnimMode::VerticalLift => {
                    approach(runner.select_t, runner.target_select, sel_rate * 0.25, dt)
                }
            }
        } else {
            0.0
        };
        if runner.target_select <= 0.0 && !any_floor_anim_active {
            runner.selected_floor = None;
            runner.select_t = 0.0;
        }
        if let Some(prev_idx) = runner.previous_floor {
            runner.prev_select_t = match select_mode {
                TwinLayerSelectAnimMode::DrawerPull => runner.floors[prev_idx].anim_t,
                TwinLayerSelectAnimMode::VerticalLift => {
                    approach(runner.prev_select_t, 0.0, runner.reset_speed * 0.25, dt)
                }
            };
            if runner.prev_select_t <= 1e-4 {
                runner.previous_floor = None;
                runner.prev_select_t = 0.0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BuildingAnimationRunner, eval_easing, spawn_layer_animation_node, step_building_animations,
    };
    use crate::env::SlotSurfaceModifiers;
    use crate::fx::FxInteractionSignals;
    use crate::registry::{NodeVisualRegistry, NodeWorldBounds};
    use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
    use bevy::camera::visibility::RenderLayers;
    use bevy::prelude::*;
    use digitaltwin_scene::{
        TwinEasingKind, TwinLayerSelectAnimMode, TwinNodeKind, TwinNodePayload, TwinSceneDocument,
        TwinSceneNode,
    };
    use bevy::platform::collections::HashMap;
    use std::time::Duration;

    #[test]
    fn layer_anim_lifts_upper_floors_on_click_and_resets_on_right_click() {
        assert!((eval_easing(TwinEasingKind::None, 0.5) - 0.5).abs() < 1e-5);
        assert!(eval_easing(TwinEasingKind::ExpOut, 0.5) > 0.5);
        assert!(eval_easing(TwinEasingKind::ExpIn, 0.5) < 0.5);

        let f1 = TwinSceneNode {
            id: "f1".to_owned(),
            name: "A号楼>1F".to_owned(),
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f2 = TwinSceneNode {
            id: "f2".to_owned(),
            name: "A号楼>2F".to_owned(),
            position: [0.0, 4.0, 0.0],
            ..TwinSceneNode::default()
        };
        let building = TwinSceneNode {
            id: "b1".to_owned(),
            name: "A号楼".to_owned(),
            ..TwinSceneNode::default()
        };
        let anim_node = TwinSceneNode {
            id: "anim-b1".to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "A号楼".to_owned(),
                expand_speed: 4.0,
                collapse_speed: 4.0,
                expand_distance: 2.0,
                select_mode: TwinLayerSelectAnimMode::VerticalLift,
                select_speed: 8.0,
                reset_speed: 8.0,
                easing: TwinEasingKind::ExpOut,
                select_distance: 6.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![building, f1, f2, anim_node.clone()],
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
        app.add_systems(Update, step_building_animations);

        let e_f1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e_f2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 4.0, 0.0))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "f1", e_f1);
                        reg.register_root(0, "f2", e_f2);
                        reg.set_world_bounds(
                            0,
                            "f2",
                            NodeWorldBounds {
                                center: [0.0, 4.0, 0.0],
                                size: [4.0, 2.0, 4.0],
                            },
                        );
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Left-click floor 1 -> floor 2 lifts upward!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f1".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
        }
        let y2_lifted = app
            .world()
            .entity(e_f2)
            .get::<Transform>()
            .expect("tf")
            .translation
            .y;
        assert!(
            y2_lifted > 8.0,
            "expected floor 2 lifted above 8m, got {y2_lifted}"
        );
        let bounds2 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "f2")
            .and_then(|r| r.world_bounds)
            .expect("bounds");
        assert!(bounds2.center[1] > 8.0);

        // Right-click resets floors back down.
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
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
        let y2_reset = app
            .world()
            .entity(e_f2)
            .get::<Transform>()
            .expect("tf")
            .translation
            .y;
        assert!(
            (y2_reset - 4.0).abs() < 0.05,
            "expected floor 2 reset to 4m, got {y2_reset}"
        );
        let _ = app.world_mut().query::<&BuildingAnimationRunner>();
    }

    #[test]
    fn building_animation_groups_three_level_prefixed_children_without_floor_parent() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.add_systems(Update, step_building_animations);

        let doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "b1".into(),
                    name: "Tower".into(),
                    kind: TwinNodeKind::TransformGroup,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "d1".into(),
                    name: "Tower>1F>Desk1".into(),
                    parent_id: Some("b1".into()),
                    position: [0.0, 0.0, 0.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "d2".into(),
                    name: "Tower>1F>Desk2".into(),
                    parent_id: Some("b1".into()),
                    position: [2.0, 0.0, 0.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "c1".into(),
                    name: "Tower>2F>Chair1".into(),
                    parent_id: Some("b1".into()),
                    position: [0.0, 4.0, 0.0],
                    ..TwinSceneNode::default()
                },
            ],
            ..TwinSceneDocument::default()
        };
        let anim_node = TwinSceneNode {
            id: "anim-tower".into(),
            kind: TwinNodeKind::LayerAnimation,
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "b1".into(),
                expand_speed: 4.0,
                collapse_speed: 4.0,
                expand_distance: 3.0,
                select_mode: TwinLayerSelectAnimMode::DrawerPull,
                select_speed: 8.0,
                reset_speed: 8.0,
                easing: TwinEasingKind::None,
                select_distance: 5.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };

        let e_d1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e_d2 = app
            .world_mut()
            .spawn(Transform::from_xyz(2.0, 0.0, 0.0))
            .id();
        let e_c1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 4.0, 0.0))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "d1", e_d1);
                        reg.register_root(0, "d2", e_d2);
                        reg.register_root(0, "c1", e_c1);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Prime Time, then click building once to expand (lifts 2F `c1` upward).
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("b1".into()));
        app.world_mut()
            .resource_mut::<Time<Virtual>>()
            .advance_by(Duration::from_secs_f32(0.1));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
        }
        let y_c1 = app
            .world()
            .entity(e_c1)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(
            y_c1 > 5.0,
            "expected 2F child c1 to expand upward, got {y_c1}"
        );

        // Click 1F sibling `d1` -> BOTH `d1` and `d2` (same 1F floor group) pull out along +Z!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("d1".into()));
        app.world_mut()
            .resource_mut::<Time<Virtual>>()
            .advance_by(Duration::from_secs_f32(0.1));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
        }
        let z_d1 = app
            .world()
            .entity(e_d1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        let z_d2 = app
            .world()
            .entity(e_d2)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(
            z_d1 > 2.0,
            "expected 1F sibling d1 to drawer-pull, got {z_d1}"
        );
        assert!(
            z_d2 > 2.0,
            "expected 1F sibling d2 to drawer-pull together, got {z_d2}"
        );

        // Verify `d1` and `d2` were grouped into a single 1F target (so `floors.len() == 2`).
        let mut q = app.world_mut().query::<&BuildingAnimationRunner>();
        let runner = q.single(app.world()).expect("runner");
        assert_eq!(runner.floors.len(), 2);
        assert_eq!(runner.floors[0].member_ids.len(), 2);

        // Right-click must reset BOTH `target_expand` and `target_select` back to base positions.
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        app.world_mut()
            .resource_mut::<Time<Virtual>>()
            .advance_by(Duration::from_secs_f32(0.1));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        for _ in 0..16 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
        }
        let y_c1_reset = app
            .world()
            .entity(e_c1)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let z_d1_reset = app
            .world()
            .entity(e_d1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(
            (y_c1_reset - 4.0).abs() < 0.05,
            "expected expanded 2F c1 to reset to y=4.0 on right-click, got {y_c1_reset}"
        );
        assert!(
            z_d1_reset.abs() < 0.05,
            "expected drawer-pulled 1F d1 to reset to z=0.0 on right-click, got {z_d1_reset}"
        );
    }

    #[test]
    fn vertical_lift_top_floor_and_follow_target_markers_sync_and_reset() {
        use digitaltwin_scene::TwinPropValue;

        let building = TwinSceneNode {
            id: "bldg-root".to_owned(),
            name: "MainBuilding".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let f1 = TwinSceneNode {
            id: "floor-1".to_owned(),
            name: "1F".to_owned(),
            parent_id: Some("bldg-root".to_owned()),
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f2 = TwinSceneNode {
            id: "floor-2".to_owned(),
            name: "2F".to_owned(),
            parent_id: Some("bldg-root".to_owned()),
            position: [0.0, 3.0, 0.0],
            ..TwinSceneNode::default()
        };
        let shelf_f2 = TwinSceneNode {
            id: "shelf-f2".to_owned(),
            name: "Shelf2".to_owned(),
            parent_id: Some("floor-2".to_owned()),
            position: [1.0, 3.0, 0.0],
            ..TwinSceneNode::default()
        };
        let mut marker_follow = TwinSceneNode {
            id: "marker-floor-2".to_owned(),
            name: "M2".to_owned(),
            kind: TwinNodeKind::Marker,
            position: [0.0, 3.8, 0.0],
            ..TwinSceneNode::default()
        };
        marker_follow
            .extra_props
            .insert("followTarget".to_owned(), TwinPropValue::Bool(true));
        marker_follow.extra_props.insert(
            "targetNodeId".to_owned(),
            TwinPropValue::Str("floor-2".to_owned()),
        );

        let mut marker_descendant = TwinSceneNode {
            id: "marker-shelf-2".to_owned(),
            name: "MS2".to_owned(),
            kind: TwinNodeKind::Marker,
            position: [1.0, 4.0, 0.0],
            ..TwinSceneNode::default()
        };
        marker_descendant
            .extra_props
            .insert("followTarget".to_owned(), TwinPropValue::Bool(true));
        marker_descendant.extra_props.insert(
            "targetNodeId".to_owned(),
            TwinPropValue::Str("shelf-f2".to_owned()),
        );

        let mut marker_child = TwinSceneNode {
            id: "marker-child".to_owned(),
            name: "MC2".to_owned(),
            kind: TwinNodeKind::Marker,
            parent_id: Some("floor-2".to_owned()),
            position: [0.0, 0.8, 0.0],
            ..TwinSceneNode::default()
        };
        marker_child
            .extra_props
            .insert("followTarget".to_owned(), TwinPropValue::Bool(true));
        marker_child.extra_props.insert(
            "targetNodeId".to_owned(),
            TwinPropValue::Str("floor-2".to_owned()),
        );

        let anim_node = TwinSceneNode {
            id: "layer-anim-1".to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "bldg-root".to_owned(),
                expand_speed: 4.0,
                collapse_speed: 4.0,
                expand_distance: 2.0,
                select_mode: TwinLayerSelectAnimMode::VerticalLift,
                select_speed: 12.0,
                reset_speed: 12.0,
                easing: TwinEasingKind::None,
                select_distance: 2.5,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![
                building,
                f1,
                f2,
                shelf_f2,
                marker_follow,
                marker_descendant,
                marker_child,
                anim_node.clone(),
            ],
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
        app.add_systems(Update, step_building_animations);

        let e_f1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e_f2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 3.0, 0.0))
            .id();
        let e_marker_follow = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 3.8, 0.0))
            .id();
        let e_marker_desc = app
            .world_mut()
            .spawn(Transform::from_xyz(1.0, 4.0, 0.0))
            .id();
        let e_marker_child = app
            .world_mut()
            .spawn((Transform::from_xyz(0.0, 0.8, 0.0), ChildOf(e_f2)))
            .id();

        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "floor-1", e_f1);
                        reg.register_root(0, "floor-2", e_f2);
                        reg.register_root(0, "marker-floor-2", e_marker_follow);
                        reg.register_root(0, "marker-shelf-2", e_marker_desc);
                        reg.register_root(0, "marker-child", e_marker_child);
                        reg.set_world_bounds(
                            0,
                            "floor-2",
                            NodeWorldBounds {
                                center: [0.0, 3.0, 0.0],
                                size: [4.0, 1.0, 4.0],
                            },
                        );
                        reg.set_world_bounds(
                            0,
                            "marker-floor-2",
                            NodeWorldBounds {
                                center: [0.0, 3.8, 0.0],
                                size: [1.0, 1.0, 1.0],
                            },
                        );
                        reg.set_world_bounds(
                            0,
                            "marker-floor-2::marker-floor-2-default",
                            NodeWorldBounds {
                                center: [0.0, 4.3, 0.0],
                                size: [1.0, 1.0, 1.0],
                            },
                        );
                        reg.set_world_bounds(
                            0,
                            "marker-child",
                            NodeWorldBounds {
                                center: [0.0, 3.8, 0.0],
                                size: [1.0, 1.0, 1.0],
                            },
                        );

                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Click the top floor (`floor-2`) -> top floor lifts by 2.5m AND followTarget markers sync!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("floor-2".to_owned()));
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }

        let y_f1 = app
            .world()
            .entity(e_f1)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y_f2 = app
            .world()
            .entity(e_f2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y_mf = app
            .world()
            .entity(e_marker_follow)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y_md = app
            .world()
            .entity(e_marker_desc)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y_mc_local = app
            .world()
            .entity(e_marker_child)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;

        assert!(y_f1.abs() < 1e-4, "floor-1 stays at 0, got {y_f1}");
        assert!(
            (y_f2 - 5.5).abs() < 0.05,
            "top floor-2 must lift to 5.5m, got {y_f2}"
        );
        assert!(
            (y_mf - 6.3).abs() < 0.05,
            "followTarget marker must lift with floor-2 to 6.3m, got {y_mf}"
        );
        assert!(
            (y_md - 6.5).abs() < 0.05,
            "descendant-targeting marker must lift with floor-2 to 6.5m, got {y_md}"
        );
        assert!(
            (y_mc_local - 0.8).abs() < 1e-4,
            "child-parented marker must not double-translate local y, got {y_mc_local}"
        );

        let reg = app.world().resource::<NodeVisualRegistry>();
        let b_mf = reg.get(0, "marker-floor-2").unwrap().world_bounds.unwrap();
        let b_mf_item = reg
            .get(0, "marker-floor-2::marker-floor-2-default")
            .unwrap()
            .world_bounds
            .unwrap();
        let b_mc = reg.get(0, "marker-child").unwrap().world_bounds.unwrap();
        assert!((b_mf.center[1] - 6.3).abs() < 0.05);
        assert!((b_mf_item.center[1] - 6.8).abs() < 0.05);
        assert!((b_mc.center[1] - 6.3).abs() < 0.05);

        // Right-click resets both floor-2 and followTarget markers back to base positions.
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time<Virtual>>()
                .advance_by(Duration::from_secs_f32(0.1));
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let y_f2_reset = app
            .world()
            .entity(e_f2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y_mf_reset = app
            .world()
            .entity(e_marker_follow)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!((y_f2_reset - 3.0).abs() < 0.05);
        assert!((y_mf_reset - 3.8).abs() < 0.05);
    }

    #[test]
    fn layer_anim_ext_controls_floor_bindings_pull_xz_and_click_gating() {
        use crate::fx::FxDiagnostics;
        use digitaltwin_scene::TwinLayerAnimationExt;

        let make_floor = |id: &str, parent: &str, y: f32| TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            parent_id: Some(parent.to_owned()),
            kind: TwinNodeKind::TransformGroup,
            position: [0.0, y, 0.0],
            ..TwinSceneNode::default()
        };
        let b_node = TwinSceneNode {
            id: "bldg".to_owned(),
            name: "bldg".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let f1 = make_floor("f1", "bldg", 0.0);
        let f2 = make_floor("f2", "bldg", 3.0);
        let f_unbound = make_floor("f3", "bldg", 6.0);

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
        app.add_systems(PostUpdate, step_building_animations);

        let e1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 3.0, 0.0))
            .id();
        let e3 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 6.0, 0.0))
            .id();

        let make_anim = |id: &str, ext: TwinLayerAnimationExt| TwinSceneNode {
            id: id.to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "bldg".into(),
                expand_speed: 10.0,
                collapse_speed: 10.0,
                expand_distance: 2.0,
                select_mode: TwinLayerSelectAnimMode::DrawerPull,
                select_speed: 10.0,
                reset_speed: 10.0,
                easing: TwinEasingKind::None,
                select_distance: 20.0,
                ext: Box::new(ext),
            }),
            ..TwinSceneNode::default()
        };

        // 1) Explicit floor_bindings + 2D pull_distance_xz.
        let anim_xz = make_anim(
            "layer-xz",
            TwinLayerAnimationExt {
                enable: true,
                allow_click: true,
                click_anim_enabled: true,
                floor_bindings: vec!["f2".into(), "f1".into()],
                pull_distance_xz: [4.5, 6.0],
                ..TwinLayerAnimationExt::default()
            },
        );
        // 2) allow_click = true but click_anim_enabled = false, and enable = false.
        let anim_no_click_anim = make_anim(
            "layer-no-select",
            TwinLayerAnimationExt {
                enable: true,
                allow_click: true,
                click_anim_enabled: false,
                ..TwinLayerAnimationExt::default()
            },
        );
        let anim_disabled = make_anim(
            "layer-disabled",
            TwinLayerAnimationExt {
                enable: false,
                allow_click: true,
                click_anim_enabled: true,
                ..TwinLayerAnimationExt::default()
            },
        );

        let doc = TwinSceneDocument {
            nodes: vec![
                b_node,
                f1,
                f2,
                f_unbound,
                anim_xz.clone(),
                anim_no_click_anim.clone(),
                anim_disabled.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "f1", e1);
                        reg.register_root(0, "f2", e2);
                        reg.register_root(0, "f3", e3);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        for node in [&anim_xz, &anim_no_click_anim, &anim_disabled] {
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node,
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
                                spawn_layer_animation_node(&mut ctx),
                                NodeSpawnOutcome::Handled
                            );
                        }
                    });
                });
            });
        app.world_mut().flush();

        // Check runner states before clicks.
        let reg = app.world().resource::<NodeVisualRegistry>();
        let r_xz_e = reg.get(0, "layer-xz").unwrap().root_entity.unwrap();
        let r_no_sel_e = reg.get(0, "layer-no-select").unwrap().root_entity.unwrap();
        let r_dis_e = reg.get(0, "layer-disabled").unwrap().root_entity.unwrap();
        assert_eq!(
            app.world()
                .entity(r_xz_e)
                .get::<BuildingAnimationRunner>()
                .unwrap()
                .floors
                .len(),
            2
        );
        assert!(
            !app.world()
                .entity(r_dis_e)
                .get::<BuildingAnimationRunner>()
                .unwrap()
                .enable
        );
        assert!(
            !app.world()
                .entity(r_no_sel_e)
                .get::<BuildingAnimationRunner>()
                .unwrap()
                .click_anim_enabled
        );

        // First verify enable = false and click_anim_enabled = false ignore f2 click while keeping f2 untouched.
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f2".into()));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        assert!(
            app.world()
                .entity(r_dis_e)
                .get::<BuildingAnimationRunner>()
                .unwrap()
                .selected_floor
                .is_none()
        );
        assert!(
            app.world()
                .entity(r_no_sel_e)
                .get::<BuildingAnimationRunner>()
                .unwrap()
                .selected_floor
                .is_none()
        );

        // Despawn the non-driving runners so only layer-xz drives e2, then verify 2D pull_distance_xz.
        app.world_mut().despawn(r_no_sel_e);
        app.world_mut().despawn(r_dis_e);
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f2".into()));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        for _ in 0..8 {
            app.update();
        }
        let tf2 = *app.world().entity(e2).get::<Transform>().unwrap();
        assert!(
            (tf2.translation.x - 4.5).abs() < 0.05,
            "got x={}",
            tf2.translation.x
        );
        assert!(
            (tf2.translation.z - 6.0).abs() < 0.05,
            "got z={}",
            tf2.translation.z
        );
    }

    #[test]
    fn layer_anim_resolves_imported_gltf_metadata_proxies_to_real_scene_floor_entities() {
        use bevy::gltf::GltfMeshName;
        use digitaltwin_scene::{TwinLayerAnimationExt, TwinPropValue};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.1),
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxInteractionSignals>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_building_animations);

        let gltf_root = app.world_mut().spawn(Transform::IDENTITY).id();
        // Empty metadata proxy entities (what scene3d.rs / instancing.rs spawn for gltfSubMesh)
        let proxy_f1 = app
            .world_mut()
            .spawn((Transform::IDENTITY, ChildOf(gltf_root)))
            .id();
        let proxy_f2 = app
            .world_mut()
            .spawn((Transform::from_xyz(0.0, 3.0, 0.0), ChildOf(gltf_root)))
            .id();
        let proxy_f3 = app
            .world_mut()
            .spawn((Transform::from_xyz(0.0, 6.0, 0.0), ChildOf(gltf_root)))
            .id();

        let make_floor_proxy = |id: &str, name: &str, y: f32| {
            let mut n = TwinSceneNode {
                id: id.to_owned(),
                name: name.to_owned(),
                parent_id: Some("bldg-wrap".to_owned()),
                kind: TwinNodeKind::Primitive,
                position: [0.0, y, 0.0],
                ..TwinSceneNode::default()
            };
            n.extra_props
                .insert("gltfSubMesh".into(), TwinPropValue::Bool(true));
            n.extra_props
                .insert("gltfRootId".into(), TwinPropValue::Str("bldg-glb".into()));
            n.extra_props
                .insert("gltfMeshName".into(), TwinPropValue::Str(name.to_owned()));
            n
        };

        let mut wrap_node = TwinSceneNode {
            id: "bldg-wrap".into(),
            name: "BuildingRoot".into(),
            parent_id: Some("bldg-glb".into()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        wrap_node
            .extra_props
            .insert("gltfSubGroup".into(), TwinPropValue::Bool(true));
        wrap_node
            .extra_props
            .insert("gltfRootId".into(), TwinPropValue::Str("bldg-glb".into()));

        let layer_node = TwinSceneNode {
            id: "layer-glb".into(),
            parent_id: Some("bldg-glb".into()),
            kind: TwinNodeKind::LayerAnimation,
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "bldg-glb".into(),
                expand_speed: 20.0,
                collapse_speed: 20.0,
                expand_distance: 2.5,
                select_mode: TwinLayerSelectAnimMode::VerticalLift,
                select_speed: 20.0,
                reset_speed: 20.0,
                easing: TwinEasingKind::None,
                select_distance: 4.0,
                ext: Box::new(TwinLayerAnimationExt::default()),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "bldg-glb".into(),
                    name: "OfficeTower".into(),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    ..TwinSceneNode::default()
                },
                wrap_node,
                make_floor_proxy("f1-proxy", "Floor1", 0.0),
                make_floor_proxy("f2-proxy", "Floor2", 3.0),
                make_floor_proxy("f3-proxy", "Floor3", 6.0),
                layer_node.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "bldg-glb", gltf_root);
                        reg.register_root(0, "f1-proxy", proxy_f1);
                        reg.register_root(0, "f2-proxy", proxy_f2);
                        reg.register_root(0, "f3-proxy", proxy_f3);
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &layer_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        // Frame 1: before async GLTF scene spawns, runner waits without permanently binding empty proxies.
        app.update();

        // Frame 2: async GLTF SceneRoot spawns real Floor1/Floor2/Floor3 groups + Mesh3d leaves.
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(4.0, 2.0, 4.0));
        let scene_root = app
            .world_mut()
            .spawn((
                Name::new("BuildingRoot"),
                Transform::IDENTITY,
                ChildOf(gltf_root),
            ))
            .id();
        let spawn_floor = |app: &mut App, name: &str, y: f32| {
            let grp = app
                .world_mut()
                .spawn((
                    Name::new(name.to_owned()),
                    Transform::from_xyz(0.0, y, 0.0),
                    ChildOf(scene_root),
                ))
                .id();
            let leaf = app
                .world_mut()
                .spawn((
                    GltfMeshName(name.to_owned()),
                    Transform::IDENTITY,
                    Mesh3d(mesh_h.clone()),
                    ChildOf(grp),
                ))
                .id();
            (grp, leaf)
        };
        let (real_f1, leaf_f1) = spawn_floor(&mut app, "Floor1", 0.0);
        let (real_f2, leaf_f2) = spawn_floor(&mut app, "Floor2", 3.0);
        let (real_f3, leaf_f3) = spawn_floor(&mut app, "Floor3", 6.0);

        // Left-click building root to expand all floors vertically
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("bldg-glb".into()));
        for _ in 0..8 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }

        let y1 = app
            .world()
            .entity(real_f1)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y2 = app
            .world()
            .entity(real_f2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y3 = app
            .world()
            .entity(real_f3)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let leaf2_y = app
            .world()
            .entity(leaf_f2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let leaf3_y = app
            .world()
            .entity(leaf_f3)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!((y1 - 0.0).abs() < 1e-3, "Floor1 stays at 0, got {y1}");
        assert!(
            (y2 - 5.5).abs() < 0.05,
            "Floor2 must expand 3.0 + 2.5 = 5.5, got {y2}"
        );
        assert!(
            (y3 - 11.0).abs() < 0.05,
            "Floor3 must expand 6.0 + 5.0 = 11.0, got {y3}"
        );
        assert!(
            leaf2_y.abs() < 1e-4 && leaf3_y.abs() < 1e-4,
            "child Mesh3d leaves must NOT be double-translated when parent Floor group moves: leaf2={leaf2_y}, leaf3={leaf3_y}"
        );
        let _ = leaf_f1;

        // Right-click resets all floors back to rest heights
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        for _ in 0..10 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let y2_reset = app
            .world()
            .entity(real_f2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        let y3_reset = app
            .world()
            .entity(real_f3)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(
            (y2_reset - 3.0).abs() < 0.05 && (y3_reset - 6.0).abs() < 0.05,
            "floors must collapse cleanly to rest heights, got y2={y2_reset} y3={y3_reset}"
        );
    }

    #[test]
    fn drawer_pull_smoothly_retracts_previous_floor_when_switching_floors() {
        use digitaltwin_scene::TwinLayerAnimationExt;

        let bldg = TwinSceneNode {
            id: "b-switch".to_owned(),
            name: "办公楼".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let f1 = TwinSceneNode {
            id: "sw-f1".to_owned(),
            name: "1F".to_owned(),
            parent_id: Some("b-switch".to_owned()),
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f2 = TwinSceneNode {
            id: "sw-f2".to_owned(),
            name: "2F".to_owned(),
            parent_id: Some("b-switch".to_owned()),
            position: [0.0, 3.0, 0.0],
            ..TwinSceneNode::default()
        };
        let anim_node = TwinSceneNode {
            id: "anim-switch".to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            parent_id: Some("b-switch".to_owned()),
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "b-switch".to_owned(),
                expand_speed: 5.0,
                collapse_speed: 5.0,
                expand_distance: 2.0,
                select_mode: TwinLayerSelectAnimMode::DrawerPull,
                select_speed: 4.0,
                reset_speed: 4.0,
                easing: TwinEasingKind::None,
                select_distance: 6.0,
                ext: Box::new(TwinLayerAnimationExt {
                    enable: true,
                    allow_click: true,
                    click_anim_enabled: true,
                    floor_bindings: vec!["sw-f1".to_owned(), "sw-f2".to_owned()],
                    pull_distance_xz: [0.0, 6.0],
                    lift_easing_name: "none".to_owned(),
                    pull_easing_name: "none".to_owned(),
                    push_easing_name: "none".to_owned(),
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![bldg, f1, f2, anim_node.clone()],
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
        app.add_systems(Update, step_building_animations);

        let e1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 3.0, 0.0))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "sw-f1", e1);
                        reg.register_root(0, "sw-f2", e2);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Click floor 1 until fully pulled out (z == 6.0).
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("sw-f1".to_owned()));
        for _ in 0..15 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        assert!(
            (app.world()
                .entity(e1)
                .get::<Transform>()
                .unwrap()
                .translation
                .z
                - 6.0)
                .abs()
                < 0.05
        );

        // Now click floor 2: on an intermediate frame, floor 1 must still be mid-retraction (0 < z < 6)
        // while floor 2 is mid-pull (0 < z < 6) — NOT snapping instantaneously!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("sw-f2".to_owned()));
        for _ in 0..4 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let z1_mid = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        let z2_mid = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(
            z1_mid > 0.5 && z1_mid < 5.5,
            "previous floor must retract smoothly, got z1={z1_mid}"
        );
        assert!(
            z2_mid > 0.5 && z2_mid < 5.5,
            "new floor must pull out smoothly, got z2={z2_mid}"
        );

        // Finish transition: floor 1 settles at 0.0, floor 2 settles at 6.0.
        for _ in 0..15 {
            app.update();
        }
        let z1_end = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        let z2_end = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(
            z1_end.abs() < 0.05,
            "previous floor must finish at 0, got {z1_end}"
        );
        assert!(
            (z2_end - 6.0).abs() < 0.05,
            "new floor must finish at 6.0, got {z2_end}"
        );
    }

    #[test]
    fn drawer_pull_rapid_three_floor_switch_and_reselect_never_snaps() {
        use digitaltwin_scene::TwinLayerAnimationExt;
        let bldg = TwinSceneNode {
            id: "b-3f".to_owned(),
            name: "3FBuilding".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let f1 = TwinSceneNode {
            id: "f3-1".to_owned(),
            name: "1F".to_owned(),
            parent_id: Some("b-3f".to_owned()),
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f2 = TwinSceneNode {
            id: "f3-2".to_owned(),
            name: "2F".to_owned(),
            parent_id: Some("b-3f".to_owned()),
            position: [0.0, 3.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f3 = TwinSceneNode {
            id: "f3-3".to_owned(),
            name: "3F".to_owned(),
            parent_id: Some("b-3f".to_owned()),
            position: [0.0, 6.0, 0.0],
            ..TwinSceneNode::default()
        };
        let anim_node = TwinSceneNode {
            id: "anim-3f".to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            parent_id: Some("b-3f".to_owned()),
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "b-3f".to_owned(),
                expand_speed: 5.0,
                collapse_speed: 5.0,
                expand_distance: 2.0,
                select_mode: TwinLayerSelectAnimMode::DrawerPull,
                select_speed: 4.0,
                reset_speed: 4.0,
                easing: TwinEasingKind::None,
                select_distance: 6.0,
                ext: Box::new(TwinLayerAnimationExt {
                    enable: true,
                    allow_click: true,
                    click_anim_enabled: true,
                    floor_bindings: vec!["f3-1".to_owned(), "f3-2".to_owned(), "f3-3".to_owned()],
                    pull_distance_xz: [0.0, 6.0],
                    lift_easing_name: "none".to_owned(),
                    pull_easing_name: "none".to_owned(),
                    push_easing_name: "none".to_owned(),
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![bldg, f1, f2, f3, anim_node.clone()],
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
        app.add_systems(Update, step_building_animations);

        let e1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 3.0, 0.0))
            .id();
        let e3 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 6.0, 0.0))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "f3-1", e1);
                        reg.register_root(0, "f3-2", e2);
                        reg.register_root(0, "f3-3", e3);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Pull floor 1 fully out (z == 6.0)
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f3-1".to_owned()));
        for _ in 0..15 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }

        // Switch to floor 2 for 4 frames (f1 ~ 3.6, f2 ~ 2.4)
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f3-2".to_owned()));
        for _ in 0..4 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let z1_before_f3 = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        let z2_before_f3 = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(z1_before_f3 > 2.0 && z2_before_f3 > 1.0);

        // Immediately switch to floor 3: on the next frame, f1 must NOT snap to 0 and f2 must smoothly retract!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f3-3".to_owned()));
        app.update();
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .clear_slot(0);
        let z1_after_f3 = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        let z2_after_f3 = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        let z3_after_f3 = app
            .world()
            .entity(e3)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(
            z1_after_f3 > 1.5 && z1_after_f3 < z1_before_f3,
            "f1 must keep retracting smoothly without snapping to 0: before={z1_before_f3}, after={z1_after_f3}"
        );
        assert!(
            z2_after_f3 > 1.0 && z2_after_f3 < z2_before_f3,
            "f2 must start retracting smoothly: before={z2_before_f3}, after={z2_after_f3}"
        );
        assert!(
            z3_after_f3 > 0.1 && z3_after_f3 < 2.0,
            "f3 must start pulling out smoothly: {z3_after_f3}"
        );

        // Now immediately re-click f1 while it is still at z1_after_f3 (> 1.5): it must resume outward from z1_after_f3, NOT teleport to 0!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("f3-1".to_owned()));
        app.update();
        let z1_resumed = app
            .world()
            .entity(e1)
            .get::<Transform>()
            .unwrap()
            .translation
            .z;
        assert!(
            z1_resumed > z1_after_f3,
            "re-clicking retracting f1 must smoothly reverse outward instead of teleporting to 0: prev={z1_after_f3}, resumed={z1_resumed}"
        );
    }

    #[test]
    fn vertical_lift_switching_floors_keeps_upper_floors_lifted_without_dip() {
        use digitaltwin_scene::TwinLayerAnimationExt;
        let bldg = TwinSceneNode {
            id: "b-vl".to_owned(),
            name: "VLBldg".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let f1 = TwinSceneNode {
            id: "vl-1".to_owned(),
            name: "1F".to_owned(),
            parent_id: Some("b-vl".to_owned()),
            position: [0.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f2 = TwinSceneNode {
            id: "vl-2".to_owned(),
            name: "2F".to_owned(),
            parent_id: Some("b-vl".to_owned()),
            position: [0.0, 3.0, 0.0],
            ..TwinSceneNode::default()
        };
        let f3 = TwinSceneNode {
            id: "vl-3".to_owned(),
            name: "3F".to_owned(),
            parent_id: Some("b-vl".to_owned()),
            position: [0.0, 6.0, 0.0],
            ..TwinSceneNode::default()
        };
        let anim_node = TwinSceneNode {
            id: "anim-vl".to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            parent_id: Some("b-vl".to_owned()),
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "b-vl".to_owned(),
                expand_speed: 5.0,
                collapse_speed: 5.0,
                expand_distance: 2.0,
                select_mode: TwinLayerSelectAnimMode::VerticalLift,
                select_speed: 4.0,
                reset_speed: 4.0,
                easing: TwinEasingKind::None,
                select_distance: 6.0,
                ext: Box::new(TwinLayerAnimationExt {
                    enable: true,
                    allow_click: true,
                    click_anim_enabled: true,
                    floor_bindings: vec!["vl-1".to_owned(), "vl-2".to_owned(), "vl-3".to_owned()],
                    lift_easing_name: "none".to_owned(),
                    ..Default::default()
                }),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![bldg, f1, f2, f3, anim_node.clone()],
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
        app.add_systems(Update, step_building_animations);

        let e1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.0, 0.0))
            .id();
        let e2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 3.0, 0.0))
            .id();
        let e3 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 6.0, 0.0))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "vl-1", e1);
                        reg.register_root(0, "vl-2", e2);
                        reg.register_root(0, "vl-3", e3);
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Click 1F -> both 2F (y=9.0) and 3F (y=12.0) lift by +6m.
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("vl-1".to_owned()));
        for _ in 0..15 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        assert!(
            (app.world()
                .entity(e3)
                .get::<Transform>()
                .unwrap()
                .translation
                .y
                - 12.0)
                .abs()
                < 0.05
        );

        // Switch directly to 2F -> 2F lowers smoothly to 3.0 while 3F must remain steadily at 12.0 with ZERO dip!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_left_click(0, Some("vl-2".to_owned()));
        for step in 0..12 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
            let y3 = app
                .world()
                .entity(e3)
                .get::<Transform>()
                .unwrap()
                .translation
                .y;
            assert!(
                (y3 - 12.0).abs() < 0.05,
                "3F must stay lifted at 12.0 without dipping on step {step}, got {y3}"
            );
        }
        let y2_end = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(
            (y2_end - 3.0).abs() < 0.05,
            "2F should settle back to 3.0, got {y2_end}"
        );
    }

    #[test]
    fn base_position_prevents_double_expand_and_allows_full_collapse_and_drawer_reset() {
        use digitaltwin_scene::{TwinLayerAnimationExt, TwinPropValue};
        use std::collections::BTreeMap;

        // Practice template scenario: expanded=true baked animY=baseY+i*2.2 into node.position
        // while also storing basePosition=[0, baseY, 0] and initialExpand=true.
        let mut f1_props = BTreeMap::new();
        f1_props.insert(
            "basePosition".to_owned(),
            TwinPropValue::Vec3([0.0, 0.9, 0.0]),
        );
        let mut f2_props = BTreeMap::new();
        f2_props.insert(
            "basePosition".to_owned(),
            TwinPropValue::Vec3([0.0, 3.7, 0.0]),
        );

        let bldg = TwinSceneNode {
            id: "practice-bldg-1".to_owned(),
            name: "一幢".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let f1 = TwinSceneNode {
            id: "practice-bldg-1-f1".to_owned(),
            name: "一幢 F1".to_owned(),
            parent_id: Some("practice-bldg-1".to_owned()),
            position: [0.0, 0.9, 0.0],
            extra_props: f1_props,
            ..TwinSceneNode::default()
        };
        // Pre-expanded position (3.7 + 2.2 = 5.9) with basePosition=[0, 3.7, 0]
        let f2 = TwinSceneNode {
            id: "practice-bldg-1-f2".to_owned(),
            name: "一幢 F2".to_owned(),
            parent_id: Some("practice-bldg-1".to_owned()),
            position: [0.0, 5.9, 0.0],
            extra_props: f2_props,
            ..TwinSceneNode::default()
        };
        let mut anim_props = BTreeMap::new();
        anim_props.insert("initialExpand".to_owned(), TwinPropValue::Bool(true));
        let anim_node = TwinSceneNode {
            id: "practice-bldg-1-layer-anim".to_owned(),
            kind: TwinNodeKind::LayerAnimation,
            parent_id: Some("practice-bldg-1".to_owned()),
            payload: Some(TwinNodePayload::LayerAnimation {
                target_building_id: "practice-bldg-1".to_owned(),
                expand_speed: 4.0,
                collapse_speed: 4.0,
                expand_distance: 2.2,
                select_mode: TwinLayerSelectAnimMode::VerticalLift,
                select_speed: 4.0,
                reset_speed: 4.0,
                easing: TwinEasingKind::None,
                select_distance: 2.2,
                ext: Box::new(TwinLayerAnimationExt {
                    enable: true,
                    allow_click: true,
                    click_anim_enabled: true,
                    floor_bindings: vec![
                        "practice-bldg-1-f1".to_owned(),
                        "practice-bldg-1-f2".to_owned(),
                    ],
                    ..Default::default()
                }),
            }),
            extra_props: anim_props,
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![bldg, f1, f2, anim_node.clone()],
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
        app.add_systems(Update, step_building_animations);

        let e1 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 0.9, 0.0))
            .id();
        let e2 = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 5.9, 0.0))
            .id();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        reg.register_root(0, "practice-bldg-1-f1", e1);
                        reg.register_root(0, "practice-bldg-1-f2", e2);
                        reg.set_world_bounds(
                            0,
                            "practice-bldg-1-f2",
                            NodeWorldBounds {
                                center: [0.0, 5.9, 0.0],
                                size: [8.4, 2.3, 6.4],
                            },
                        );
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &anim_node,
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
                            spawn_layer_animation_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        // Frame 1: F2 must stay at 5.9 (3.7 + 2.2), NOT double-expanded to 8.1!
        app.update();
        let y2_exp = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(
            (y2_exp - 5.9).abs() < 0.05,
            "expanded F2 must stay at 5.9m without double-offset, got {y2_exp}"
        );

        // Right-click reset: F2 must collapse all the way back to basePosition y=3.7 (and bounds too)!
        app.world_mut()
            .resource_mut::<FxInteractionSignals>()
            .push_right_click(0);
        for _ in 0..15 {
            app.update();
            app.world_mut()
                .resource_mut::<FxInteractionSignals>()
                .clear_slot(0);
        }
        let y2_rest = app
            .world()
            .entity(e2)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(
            (y2_rest - 3.7).abs() < 0.05,
            "right-click reset must collapse F2 to basePosition 3.7m, got {y2_rest}"
        );
        let b2_rest = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "practice-bldg-1-f2")
            .and_then(|r| r.world_bounds)
            .expect("bounds");
        assert!(
            (b2_rest.center[1] - 3.7).abs() < 0.05,
            "F2 picking bounds must match collapsed 3.7m, got {}",
            b2_rest.center[1]
        );
    }
}
