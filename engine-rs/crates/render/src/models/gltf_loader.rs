//! GLB/GLTF/`.obj3` and extended geometry model loader, `WorldInstanceReady` observer,
//! negative-determinant `cull_mode` inversion, sub-mesh visibility/tinting, and `PostUpdate` AABB sync.

use bevy::{
    asset::LoadState,
    camera::{
        primitives::MeshAabb,
        visibility::{NoFrustumCulling, RenderLayers},
    },
    ecs::system::SystemParam,
    gltf::{Gltf, GltfMesh, GltfMeshName},
    light::{NotShadowCaster, NotShadowReceiver},
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::Face,
    world_serialization::{WorldAssetRoot, WorldInstanceReady},
};
use digitaltwin_scene::{
    TwinFaceCameraMode, TwinMaterialDef, TwinNodePayload, TwinPropValue, TwinSceneDocument,
    TwinSceneNode, twin_v2::TwinMaterialKind,
};

use crate::{
    asset_hub::{
        BinaryAssetHub, ensure_image_mip_chain_and_anisotropy, is_image_eligible_for_mip_chain,
    },
    fx::{FxDiagnosticCode, FxDiagnostics},
    materials::{
        AlphaIndexSortOrder, MaterialResolveInput, PendingPbrExtUpgrade,
        build_pending_pbr_ext_upgrade, resolve_node_material,
    },
    models::{
        clipping::{ClipLeafTarget, ClipPlaneCutter},
        mesh_formats::ModelsMeshCache,
        primitives::{
            BillboardMode, resolve_billboard_mode, resolve_node_alpha_index, sanitized_node_scale,
        },
        room_culling::parse_room_volume,
    },
    node_props::{prop_bool, prop_bool_opt, prop_f32_opt, prop_str},
    plotting::attach_trigger_target_if_needed,
    postfx::parse_hex_color,
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, TwinSceneEntity, should_suppress_shadow_casting},
};

/// Per-submesh override captured from child `gltfSubMesh` nodes or multi-row `由名称控制` tables.
#[derive(Debug, Clone, Default)]
pub struct GltfSubMeshOverride {
    /// Whether this sub-mesh is visible (`是否显示`).
    pub visible: bool,
    /// Optional explicit visibility override from `由名称控制` (`Some(true)` overrides `!show_sub_elements`).
    pub explicit_visibility: Option<bool>,
    /// Whether this sub-mesh casts shadows (`产生阴影`).
    pub cast_shadows: bool,
    /// Whether this sub-mesh receives shadows (`接受阴影`).
    pub receive_shadows: bool,
    /// Sub-mesh opacity (`0.0..=1.0`).
    pub opacity: f32,
    /// Disable frustum culling (`画面外也渲染`).
    pub always_render: bool,
    /// Optional transparent sort order override (`透明渲染层级`).
    pub alpha_index: Option<i32>,
    /// Optional vertex color tint (`使用顶点颜色` + `顶点颜色` / `由名称控制 -> 控制颜色`).
    pub vertex_tint: Option<Color>,
    /// Optional explicit material override from `materialId`.
    pub override_material: Option<Handle<StandardMaterial>>,
    /// Optional sub-mesh-level `PbrSurfaceExtension` / `Lightmap` upgrade derived from `materialId`.
    pub pbr_ext_upgrade: Option<PendingPbrExtUpgrade>,
}

/// GPU preheat warmup state (`启用预热`) keeping frustum-independent extraction active
/// for the initial warmup frames after instantiation before restoring authored culling.
#[derive(Component, Debug, Clone, Copy, PartialEq, Eq)]
pub struct GltfPreheatWarmup {
    /// Remaining rendered frames to keep [`NoFrustumCulling`] active after instantiation.
    pub remaining_frames: u8,
    /// True when the root node also explicitly authored `always-render` (`画面外也渲染`).
    pub keep_always_render: bool,
}

/// Pending or instantiated GLTF/OBJ3/geometry model state on a `GltfModel` root entity.
#[derive(Component, Debug, Clone)]
pub struct PendingGltfModel {
    pub slot: usize,
    pub node_id: String,
    pub model_url: String,
    pub handle: Option<Handle<Gltf>>,
    pub instantiated: bool,
    pub failed: bool,
    pub show_sub_elements: bool,
    pub visible_mesh_name: Option<String>,
    pub visible_mesh_value: bool,
    pub color_mesh_name: Option<String>,
    pub color_mesh_value: Option<Color>,
    pub cast_shadows: bool,
    pub receive_shadows: bool,
    pub opacity: f32,
    pub negative_det: bool,
    pub cull_flipped: bool,
    pub override_material: bool,
    pub is_water_material: bool,
    pub fallback_material: Handle<StandardMaterial>,
    pub sub_mesh_overrides: HashMap<String, GltfSubMeshOverride>,
}

/// Tiled world-space segment transforms for an `enclosure-wall` (`围墙`, e.g. `铁轨`) glTF node.
#[derive(Component, Debug, Clone)]
pub struct EnclosureWallTiles(pub Vec<Transform>);

/// Preserved GLTF surface metadata (`ssr-enabled`, `ssr-depth`, `receive-ao-area`).
#[derive(Component, Debug, Clone, Copy)]
pub struct GltfSurfaceMetadata {
    pub ssr_enabled: bool,
    pub ssr_depth: f32,
    pub receive_ao_area: bool,
}

/// Marker requesting a world-space AABB recomputation in `PostUpdate` after `TransformSystems::Propagate`.
#[derive(Component, Debug, Clone)]
pub struct NeedsBoundsSync {
    pub slot: usize,
    pub node_id: String,
}

/// Flips triangle face culling (`Back` <-> `Front`) when an odd number of negative scale axes exist.
#[must_use]
pub const fn flip_cull_mode(cull_mode: Option<Face>) -> Option<Face> {
    match cull_mode {
        Some(Face::Back) => Some(Face::Front),
        Some(Face::Front) => Some(Face::Back),
        None => None,
    }
}

fn prop_str_list<'a>(node: &'a TwinSceneNode, key: &str) -> Option<&'a [String]> {
    match node.extra_props.get(key) {
        Some(TwinPropValue::StrList(list)) if !list.is_empty() => Some(list.as_slice()),
        _ => None,
    }
}

fn prop_usize_opt(node: &TwinSceneNode, keys: &[&str]) -> Option<usize> {
    for (k, v) in &node.extra_props {
        if keys.iter().any(|cand| k == cand) {
            match v {
                TwinPropValue::Int(i) if *i >= 0 => return usize::try_from(*i).ok(),
                TwinPropValue::Float(f) if f.is_finite() && *f >= 0.0 => {
                    return Some(*f as usize);
                }
                _ => {}
            }
        }
    }
    None
}

fn prop_vec3_opt(node: &TwinSceneNode, keys: &[&str]) -> Option<Vec3> {
    for (k, v) in &node.extra_props {
        if !keys.iter().any(|cand| k == cand) {
            continue;
        }
        match v {
            TwinPropValue::Vec3(arr) if arr.iter().all(|c| c.is_finite()) => {
                return Some(Vec3::from_array(*arr));
            }
            TwinPropValue::FloatList(vals)
                if vals.len() >= 3 && vals[..3].iter().all(|c| c.is_finite()) =>
            {
                return Some(Vec3::new(vals[0] as f32, vals[1] as f32, vals[2] as f32));
            }
            _ => {}
        }
    }
    None
}

fn parse_enclosure_wall_size(node: &TwinSceneNode) -> (f32, f32) {
    for key in ["wall-size", "wallSize"] {
        if let Some(val) = node.extra_props.get(key) {
            match val {
                TwinPropValue::FloatList(vals) if vals.len() >= 2 => {
                    let w = vals[0] as f32;
                    let h = vals[1] as f32;
                    if w.is_finite() && h.is_finite() {
                        return (w.max(0.05), h.max(0.05));
                    }
                }
                TwinPropValue::Vec3(arr) if arr[0].is_finite() && arr[1].is_finite() => {
                    return (arr[0].max(0.05), arr[1].max(0.05));
                }
                _ => {}
            }
        }
    }
    (4.59, 0.693)
}

fn parse_enclosure_points(node: &TwinSceneNode, offset: Vec3) -> Vec<Vec3> {
    for key in ["points", "waypoints"] {
        if let Some(TwinPropValue::FloatList(vals)) = node.extra_props.get(key) {
            let (chunks, _) = vals.as_chunks::<3>();
            let pts: Vec<Vec3> = chunks
                .iter()
                .filter_map(|c| {
                    let v = Vec3::new(c[0] as f32, c[1] as f32, c[2] as f32);
                    v.is_finite().then_some(v + offset)
                })
                .collect();
            if !pts.is_empty() {
                return pts;
            }
        }
    }
    Vec::new()
}

/// Computes segment-subdivided world-space tile transforms along the spline for `enclosure-wall` (`铁轨`).
#[must_use]
pub fn compute_enclosure_wall_tiles(
    twin_doc: &TwinSceneDocument,
    node: &TwinSceneNode,
) -> Option<Vec<Transform>> {
    if prop_str(node, &["kitPieceType", "pieceType"]) != Some("enclosure-wall") {
        return None;
    }
    let parent_node = node
        .parent_id
        .as_deref()
        .and_then(|pid| twin_doc.nodes.iter().find(|n| n.id == pid));
    let offset = prop_vec3_opt(node, &["offset", "pathOffset"])
        .or_else(|| parent_node.and_then(|p| prop_vec3_opt(p, &["offset", "pathOffset"])))
        .unwrap_or(Vec3::ZERO);
    let closed = prop_bool(node, &["closed", "pathClosed"], false)
        || parent_node.is_some_and(|p| prop_bool(p, &["closed", "pathClosed"], false));

    let mut pts = parse_enclosure_points(node, offset);
    if pts.is_empty()
        && let Some(parent) = parent_node
    {
        pts = parse_enclosure_points(parent, offset);
    }
    if pts.len() < 2 {
        return Some(Vec::new());
    }

    let (wall_w, wall_h) = parse_enclosure_wall_size(node);
    let base_size =
        prop_vec3_opt(node, &["base-size", "baseSize"]).unwrap_or(Vec3::new(1.5, 0.7, 5.0));
    let base_w = base_size.x.abs().max(0.05);
    let base_h = base_size.y.abs().max(0.05);
    let base_tile_len = base_size.z.abs().max(0.2);

    let mut tiles = Vec::new();
    let seg_count = pts.len() - 1;
    let total_segs = if closed && pts.len() >= 3 {
        seg_count + 1
    } else {
        seg_count
    };
    for seg_idx in 0..total_segs {
        let p0 = pts[seg_idx];
        let p1 = pts[(seg_idx + 1) % pts.len()];
        let delta = p1 - p0;
        let seg_len = delta.length();
        if !seg_len.is_finite() || seg_len < 1e-4 {
            continue;
        }
        let tile_count = ((seg_len / base_tile_len).round() as usize).clamp(1, 4096);
        let sub_len = seg_len / (tile_count as f32);
        let dir = delta / seg_len;
        let rot = if delta.y.abs() <= 1e-3 * seg_len || dir.y.abs() >= 0.999 {
            Quat::from_rotation_y(delta.x.atan2(delta.z))
        } else {
            Transform::IDENTITY.looking_to(-dir, Vec3::Y).rotation
        };
        let scale = Vec3::new(wall_w / base_w, wall_h / base_h, sub_len / base_tile_len);
        for k in 0..tile_count {
            let t = (k as f32 + 0.5) / (tile_count as f32);
            let mid = p0.lerp(p1, t);
            tiles.push(
                Transform::from_translation(mid)
                    .with_rotation(rot)
                    .with_scale(scale),
            );
        }
    }
    Some(tiles)
}

fn inherited_prop_with<'a, T>(
    twin_doc: &'a TwinSceneDocument,
    node: &'a TwinSceneNode,
    keys: &[&str],
    read: fn(&'a TwinSceneNode, &[&str]) -> Option<T>,
) -> Option<T> {
    if let Some(val) = read(node, keys) {
        return Some(val);
    }
    let mut parent_opt = node.parent_id.as_deref();
    for _ in 0..8 {
        let Some(pid) = parent_opt else { break };
        let Some(parent) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
            break;
        };
        if let Some(val) = read(parent, keys) {
            return Some(val);
        }
        parent_opt = parent.parent_id.as_deref();
    }
    None
}

fn inherited_prop_bool(
    twin_doc: &TwinSceneDocument,
    node: &TwinSceneNode,
    keys: &[&str],
    default_val: bool,
) -> bool {
    inherited_prop_with(twin_doc, node, keys, prop_bool_opt).unwrap_or(default_val)
}

fn inherited_prop_f32(
    twin_doc: &TwinSceneDocument,
    node: &TwinSceneNode,
    keys: &[&str],
    default_val: f32,
) -> f32 {
    inherited_prop_with(twin_doc, node, keys, prop_f32_opt).unwrap_or(default_val)
}

fn is_descendant_of_node(
    twin_doc: &TwinSceneDocument,
    candidate: &TwinSceneNode,
    ancestor_id: &str,
) -> bool {
    let mut parent_opt = candidate.parent_id.as_deref();
    for _ in 0..32 {
        let Some(pid) = parent_opt else { return false };
        if pid == ancestor_id {
            return true;
        }
        let Some(parent) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
            return false;
        };
        parent_opt = parent.parent_id.as_deref();
    }
    false
}

fn is_inline_sub_override_visible(
    twin_doc: &TwinSceneDocument,
    node: &TwinSceneNode,
    root_id: &str,
    is_night: bool,
) -> bool {
    if !node.visible
        || prop_bool_opt(node, &["enable"]) == Some(false)
        || crate::scene3d::is_node_night_hidden(node, is_night)
    {
        return false;
    }
    let mut parent_opt = node.parent_id.as_deref();
    for _ in 0..32 {
        let Some(pid) = parent_opt else { break };
        if pid == root_id {
            break;
        }
        let Some(parent) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
            break;
        };
        if !parent.visible
            || prop_bool_opt(parent, &["enable"]) == Some(false)
            || crate::scene3d::is_node_night_hidden(parent, is_night)
        {
            return false;
        }
        parent_opt = parent.parent_id.as_deref();
    }
    true
}

fn is_neutral_white_color(color: Color) -> bool {
    let s = color.to_srgba();
    (s.red - 1.0).abs() < 1e-3
        && (s.green - 1.0).abs() < 1e-3
        && (s.blue - 1.0).abs() < 1e-3
        && (s.alpha - 1.0).abs() < 1e-3
}

fn extract_gltf_url(node: &TwinSceneNode) -> String {
    if prop_bool(node, &["isMap3d"], false) {
        return String::new();
    }
    if let Some(TwinNodePayload::GltfModel { model_url, .. }) = &node.payload
        && !model_url.trim().is_empty()
    {
        return model_url.trim().to_owned();
    }
    prop_str(
        node,
        &["modelUrl", "gltfUrl", "model", "gltf-url", "url", "src"],
    )
    .unwrap_or("")
    .to_owned()
}

/// Spawns a `TwinNodeKind::GltfModel` root entity, handling synchronous extended geometry blobs
/// (`.obj`/`.stl`/`.ply`/`.splat`) and queuing asynchronous `.glb`/`.gltf`/`.obj3` assets.
pub fn spawn_gltf_model_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let model_url = extract_gltf_url(ctx.node);
    let (payload_show_sub, clipping_enabled, clipping_normal, clipping_distance) =
        match &ctx.node.payload {
            Some(TwinNodePayload::GltfModel {
                show_sub_elements,
                clipping_enabled,
                clipping_normal,
                clipping_distance,
                ..
            }) => (
                *show_sub_elements,
                *clipping_enabled,
                *clipping_normal,
                *clipping_distance,
            ),
            _ => (true, false, [0.0, 1.0, 0.0], 0.0),
        };

    let show_sub_elements = prop_bool(
        ctx.node,
        &["show-children", "showSubElements"],
        payload_show_sub,
    );
    let visible_mesh_name =
        prop_str(ctx.node, &["visible-mesh-name", "visibleMeshName"]).map(str::to_owned);
    let visible_mesh_value = prop_bool(ctx.node, &["visible-mesh-value", "visibleMeshValue"], true);
    let color_mesh_name =
        prop_str(ctx.node, &["color-mesh-name", "colorMeshName"]).map(str::to_owned);
    let color_mesh_value =
        prop_str(ctx.node, &["color-mesh-value", "colorMeshValue"]).and_then(parse_hex_color);

    let ssr_enabled = inherited_prop_bool(
        ctx.twin_doc,
        ctx.node,
        &["ssr-enabled", "ssrEnabled"],
        false,
    );
    let ssr_depth = inherited_prop_f32(
        ctx.twin_doc,
        ctx.node,
        &["ssr-depth", "SSR-depth", "custom-SSR-depth"],
        10.0,
    );
    let receive_ao_area = inherited_prop_bool(
        ctx.twin_doc,
        ctx.node,
        &[
            "receive-ao-area",
            "receiveAoArea",
            "receive-ao-region",
            "receiveAoRegion",
        ],
        true,
    );
    let receive_decals = inherited_prop_bool(
        ctx.twin_doc,
        ctx.node,
        &[
            "receive-decal",
            "receiveDecal",
            "receiveDecals",
            "receive_decals",
        ],
        true,
    );

    let local_scale = sanitized_node_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = local_scale;
    let mut world_transform = ctx.world_transform;
    world_transform.scale *= local_scale;

    let negative_det =
        (world_transform.scale.x * world_transform.scale.y * world_transform.scale.z) < 0.0;
    let cast_shadows = !should_suppress_shadow_casting(ctx.node);
    let receive_shadows = ctx.node.receive_shadows;
    let opacity = ctx.node.opacity.clamp(0.0, 1.0);

    let resolved_mat_def = ctx
        .node
        .material_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .and_then(|id| ctx.material_map.get(id));
    let override_material = resolved_mat_def.is_some();
    let is_water_material = resolved_mat_def.is_some_and(|def| def.kind == TwinMaterialKind::Water);

    let mat_input = MaterialResolveInput {
        node: ctx.node,
        material_map: ctx.material_map,
        is_night: ctx.is_night,
        weather_mods: ctx.weather_mods,
        selected: ctx.selected,
        hovered: ctx.hovered,
        binary_hub: ctx.binary_hub,
    };
    let fallback_material = resolve_node_material(&mat_input, ctx.materials);
    let mut pbr_ext_upgrade = build_pending_pbr_ext_upgrade(ctx.slot, &mat_input, &[]);
    if let Some(up) = pbr_ext_upgrade.as_mut() {
        if !receive_ao_area {
            up.extension.uniforms.params1.z = 0.0;
        }
        up.extension.uniforms.decal_meta.x = if receive_decals { 1.0 } else { 0.0 };
    }

    let has_geometry_blob = !model_url.is_empty()
        && ctx
            .binary_hub
            .is_some_and(|hub| hub.geometry_blob_len(&model_url).is_some());

    let gltf_handle = if model_url.is_empty() || has_geometry_blob {
        None
    } else {
        ctx.binary_hub
            .and_then(|hub| hub.resolve_gltf(&model_url).cloned())
    };

    let mut ecmd = ctx.commands.spawn((
        local_transform,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        GltfSurfaceMetadata {
            ssr_enabled,
            ssr_depth,
            receive_ao_area,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    let always_render = prop_bool(ctx.node, &["always-render", "alwaysRender"], false);
    let warmup_enabled = prop_bool(
        ctx.node,
        &["warmup", "preheat", "enable-warmup", "enableWarmup"],
        false,
    );
    if always_render || warmup_enabled {
        ecmd.insert(NoFrustumCulling);
    }
    if warmup_enabled {
        ecmd.insert(GltfPreheatWarmup {
            remaining_frames: 2,
            keep_always_render: always_render,
        });
    }
    let billboard = resolve_billboard_mode(ctx.node, TwinFaceCameraMode::None);
    if billboard != TwinFaceCameraMode::None {
        ecmd.insert(BillboardMode {
            slot: ctx.slot,
            mode: billboard,
        });
    }
    let root_alpha_index = resolve_node_alpha_index(ctx.node, 0);
    if root_alpha_index != 0 {
        ecmd.insert(AlphaIndexSortOrder(root_alpha_index));
    }
    if let Some(mut room) = parse_room_volume(ctx.node, local_scale) {
        room.slot = ctx.slot;
        ecmd.insert(room);
    }
    if let Some(phys) = crate::models::physics::parse_model_physics_body(
        ctx.slot,
        ctx.node,
        local_transform.translation,
        local_scale,
        ctx.selected
            || ctx
                .visual_registry
                .is_selected_in_editor(ctx.slot, &ctx.node.id),
    ) {
        ecmd.insert(phys);
    }
    if clipping_enabled {
        ecmd.insert(ClipPlaneCutter {
            slot: ctx.slot,
            target_node_id: ctx.node.id.clone(),
            local_normal: Vec3::from_array(clipping_normal),
            local_offset: clipping_distance,
        });
    }

    let already_instantiated = false;

    // Collect per-submesh overrides from expanded `gltfSubMesh` proxies and `库模型` inline tree nodes.
    let mut sub_mesh_overrides: HashMap<String, GltfSubMeshOverride> = HashMap::new();
    let mut inline_parents_with_inline_kids: HashSet<&str> = HashSet::new();
    let mut belonging_inline_ids: Vec<&str> = Vec::new();
    for candidate in &ctx.twin_doc.nodes {
        let ckpt = prop_str(candidate, &["kitPieceType"]);
        if !matches!(ckpt, Some("inline-library-mesh" | "inline-primitive-leaf")) {
            continue;
        }
        let belongs = prop_str(candidate, &["gltfRootId"]) == Some(ctx.node.id.as_str())
            || is_descendant_of_node(ctx.twin_doc, candidate, &ctx.node.id);
        if !belongs {
            continue;
        }
        belonging_inline_ids.push(candidate.id.as_str());
        if let Some(pid) = candidate.parent_id.as_deref() {
            inline_parents_with_inline_kids.insert(pid);
        }
    }
    let inline_leaf_count = belonging_inline_ids
        .iter()
        .filter(|id| !inline_parents_with_inline_kids.contains(**id))
        .count();

    for child in &ctx.twin_doc.nodes {
        let kpt = prop_str(child, &["kitPieceType"]);
        let is_proxy = crate::models::role::is_gltf_submesh_proxy_node(child);
        let is_inline_library_node =
            matches!(kpt, Some("inline-library-mesh" | "inline-primitive-leaf"));
        if !is_proxy && !is_inline_library_node {
            continue;
        }
        let belongs_here = prop_str(child, &["gltfRootId"]) == Some(ctx.node.id.as_str())
            || is_descendant_of_node(ctx.twin_doc, child, &ctx.node.id);
        if !belongs_here {
            continue;
        }
        let mesh_key = prop_str(child, &["gltfMeshName"])
            .unwrap_or(child.name.as_str())
            .trim();
        if mesh_key.is_empty() {
            continue;
        }
        let vertex_tint = prop_str(child, &["albedoColorOverride"])
            .and_then(parse_hex_color)
            .or_else(|| {
                if prop_bool(child, &["use-vertex-color", "useVertexColors"], false) {
                    prop_str(child, &["vertex-color", "vertexColor"])
                        .and_then(parse_hex_color)
                        .filter(|c| !is_neutral_white_color(*c))
                } else {
                    None
                }
            });
        let bound_mat_ids: Vec<&str> = prop_str_list(child, "boundMaterialIds")
            .map(|list| {
                list.iter()
                    .map(|s| s.trim())
                    .filter(|id| !id.is_empty() && ctx.material_map.contains_key(*id))
                    .collect()
            })
            .unwrap_or_default();
        let has_multi_bound_mats = kpt == Some("inline-library-mesh")
            && !inline_parents_with_inline_kids.contains(child.id.as_str())
            && bound_mat_ids.len() > 1;
        let (child_override_mat, child_pbr_upgrade) = if has_multi_bound_mats {
            (None, None)
        } else {
            child
                .material_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .filter(|id| ctx.material_map.contains_key(*id))
                .map_or((None, None), |_| {
                    let mut mat_child = child.clone();
                    mat_child.opacity = 1.0;
                    let child_input = MaterialResolveInput {
                        node: &mat_child,
                        material_map: ctx.material_map,
                        is_night: ctx.is_night,
                        weather_mods: ctx.weather_mods,
                        selected: false,
                        hovered: false,
                        binary_hub: ctx.binary_hub,
                    };
                    let mat_h = resolve_node_material(&child_input, ctx.materials);
                    let mut up = build_pending_pbr_ext_upgrade(ctx.slot, &child_input, &[]);
                    if let Some(u) = up.as_mut() {
                        if !receive_ao_area {
                            u.extension.uniforms.params1.z = 0.0;
                        }
                        u.extension.uniforms.decal_meta.x = if receive_decals { 1.0 } else { 0.0 };
                    }
                    (Some(mat_h), up)
                })
        };
        let child_alpha = resolve_node_alpha_index(child, 0);
        let eff_visible =
            is_inline_sub_override_visible(ctx.twin_doc, child, &ctx.node.id, ctx.is_night);
        let entry = GltfSubMeshOverride {
            visible: eff_visible,
            explicit_visibility: is_inline_library_node.then_some(eff_visible),
            cast_shadows: !should_suppress_shadow_casting(child),
            receive_shadows: child.receive_shadows,
            opacity: child.opacity.clamp(0.0, 1.0),
            always_render: prop_bool(child, &["always-render", "alwaysRender"], false),
            alpha_index: (child_alpha != 0).then_some(child_alpha),
            vertex_tint,
            override_material: child_override_mat,
            pbr_ext_upgrade: child_pbr_upgrade,
        };
        if has_multi_bound_mats {
            let per_mat_specific: Vec<Vec<&str>> = bound_mat_ids
                .iter()
                .map(|mat_id| {
                    ctx.material_map
                        .get(*mat_id)
                        .copied()
                        .map(extract_specific_gltf_mesh_names)
                        .unwrap_or_default()
                })
                .collect();
            let mut specific_name_counts: HashMap<&str, usize> = HashMap::new();
            for names in &per_mat_specific {
                for name in names {
                    *specific_name_counts.entry(*name).or_insert(0) += 1;
                }
            }
            let any_unique_single_leaf_keys = inline_leaf_count == 1
                && per_mat_specific.iter().any(|names| {
                    names
                        .iter()
                        .any(|n| specific_name_counts.get(n).copied().unwrap_or(0) == 1)
                });
            let prim_prefix = format!("{mesh_key}_primitive");

            for (fallback_idx, mat_id) in bound_mat_ids.iter().enumerate() {
                let mut prim_node = child.clone();
                prim_node.opacity = 1.0;
                prim_node.material_id = Some((*mat_id).to_owned());
                let prim_input = MaterialResolveInput {
                    node: &prim_node,
                    material_map: ctx.material_map,
                    is_night: ctx.is_night,
                    weather_mods: ctx.weather_mods,
                    selected: false,
                    hovered: false,
                    binary_hub: ctx.binary_hub,
                };
                let prim_handle = resolve_node_material(&prim_input, ctx.materials);
                let mut prim_upgrade = build_pending_pbr_ext_upgrade(ctx.slot, &prim_input, &[]);
                if let Some(u) = prim_upgrade.as_mut() {
                    if !receive_ao_area {
                        u.extension.uniforms.params1.z = 0.0;
                    }
                    u.extension.uniforms.decal_meta.x = if receive_decals { 1.0 } else { 0.0 };
                }
                let mut prim_entry = entry.clone();
                prim_entry.override_material = Some(prim_handle);
                prim_entry.pbr_ext_upgrade = prim_upgrade;

                let local_prim_keys: Vec<&str> = per_mat_specific[fallback_idx]
                    .iter()
                    .copied()
                    .filter(|name| name.starts_with(&prim_prefix))
                    .collect();
                if !local_prim_keys.is_empty() {
                    // Explicit per-primitive routing from `extractGlbPbrMaterials` (e.g.
                    // `男学生_head_primitive0..4`): bind only this leaf's local primitive keys
                    // without leaking global `gltfMaterialIndex` or `__prim_idx:*` across siblings.
                    for key in local_prim_keys {
                        sub_mesh_overrides.insert((*key).to_owned(), prim_entry.clone());
                    }
                } else if any_unique_single_leaf_keys {
                    // Single fallback leaf wrapping a multi-mesh GLB (e.g. `救护车_主体网格`):
                    // route each material by its exact non-colliding `gltfMeshNames` instead of
                    // matching traversal `mesh_index` via `__prim_idx:*`.
                    for key in &per_mat_specific[fallback_idx] {
                        if specific_name_counts.get(key).copied().unwrap_or(0) == 1 {
                            sub_mesh_overrides
                                .entry((*key).to_owned())
                                .or_insert_with(|| prim_entry.clone());
                        }
                    }
                } else if inline_leaf_count == 1 {
                    // Single-leaf multi-primitive fallback with no `gltfMeshNames` (e.g. rocks).
                    let prim_idx = ctx
                        .material_map
                        .get(*mat_id)
                        .and_then(|m| match m.extra_props.get("gltfMaterialIndex") {
                            Some(TwinPropValue::Int(i)) if *i >= 0 => usize::try_from(*i).ok(),
                            Some(TwinPropValue::Float(f)) if f.is_finite() && *f >= 0.0 => {
                                Some(*f as usize)
                            }
                            _ => None,
                        })
                        .unwrap_or(fallback_idx);
                    sub_mesh_overrides.insert(
                        format!("{mesh_key}_primitive{prim_idx}"),
                        prim_entry.clone(),
                    );
                    sub_mesh_overrides.insert(format!("__prim_idx:{prim_idx}"), prim_entry);
                } else {
                    // Multi-leaf fallback without `gltfMeshNames`: use local primitive index only.
                    sub_mesh_overrides.insert(
                        format!("{mesh_key}_primitive{fallback_idx}"),
                        prim_entry,
                    );
                }
            }
        }
        sub_mesh_overrides.insert(mesh_key.to_owned(), entry.clone());
        if kpt == Some("inline-primitive-leaf")
            && let Some(prim_idx) = prop_usize_opt(child, &["primitiveIndex", "primitive_index"])
        {
            sub_mesh_overrides.insert(format!("__prim_idx:{prim_idx}"), entry);
        } else if kpt == Some("inline-library-mesh")
            && inline_leaf_count == 1
            && !inline_parents_with_inline_kids.contains(child.id.as_str())
        {
            sub_mesh_overrides.insert("*".to_owned(), entry);
        }
    }

    // For unexpanded root `gltfModel` nodes carrying auto-registered multi-material
    // `boundMaterialIds`, route each material to its extracted `gltfMeshNames` so live PBR edits
    // apply per mesh while preserving embedded glTF textures.
    if sub_mesh_overrides.is_empty()
        && !override_material
        && let Some(root_bound_ids) = prop_str_list(ctx.node, "boundMaterialIds")
    {
        let valid_root_ids: Vec<&str> = root_bound_ids
            .iter()
            .map(|s| s.trim())
            .filter(|id| !id.is_empty() && ctx.material_map.contains_key(*id))
            .collect();
        for mat_id in &valid_root_ids {
            let Some(mat_def) = ctx.material_map.get(*mat_id) else {
                continue;
            };
            let mesh_names = extract_specific_gltf_mesh_names(mat_def);
            if mesh_names.is_empty() {
                continue;
            }
            let mut bound_node = ctx.node.clone();
            bound_node.opacity = 1.0;
            bound_node.material_id = Some((*mat_id).to_owned());
            let bound_input = MaterialResolveInput {
                node: &bound_node,
                material_map: ctx.material_map,
                is_night: ctx.is_night,
                weather_mods: ctx.weather_mods,
                selected: false,
                hovered: false,
                binary_hub: ctx.binary_hub,
            };
            let bound_handle = resolve_node_material(&bound_input, ctx.materials);
            let mut bound_upgrade = build_pending_pbr_ext_upgrade(ctx.slot, &bound_input, &[]);
            if let Some(u) = bound_upgrade.as_mut() {
                if !receive_ao_area {
                    u.extension.uniforms.params1.z = 0.0;
                }
                u.extension.uniforms.decal_meta.x = if receive_decals { 1.0 } else { 0.0 };
            }
            let bound_entry = GltfSubMeshOverride {
                visible: true,
                explicit_visibility: None,
                cast_shadows,
                receive_shadows,
                opacity: 1.0,
                always_render,
                alpha_index: None,
                vertex_tint: None,
                override_material: Some(bound_handle),
                pbr_ext_upgrade: bound_upgrade,
            };
            for mesh_name in mesh_names {
                sub_mesh_overrides
                    .entry(mesh_name.to_owned())
                    .or_insert_with(|| bound_entry.clone());
            }
        }
    }

    apply_by_name_list_overrides(
        ctx.node,
        cast_shadows,
        receive_shadows,
        &mut sub_mesh_overrides,
    );

    ecmd.insert(PendingGltfModel {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        model_url,
        handle: gltf_handle,
        instantiated: already_instantiated,
        failed: false,
        show_sub_elements,
        visible_mesh_name,
        visible_mesh_value,
        color_mesh_name,
        color_mesh_value,
        cast_shadows,
        receive_shadows,
        opacity,
        negative_det,
        cull_flipped: already_instantiated && negative_det,
        override_material,
        is_water_material,
        fallback_material: fallback_material.clone(),
        sub_mesh_overrides,
    });
    let enclosure_tiles = compute_enclosure_wall_tiles(ctx.twin_doc, ctx.node);
    if let Some(tiles) = &enclosure_tiles {
        ecmd.insert(EnclosureWallTiles(tiles.clone()));
    }
    if let Some(pbr_up) = pbr_ext_upgrade {
        ecmd.insert(pbr_up);
    }
    attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    crate::fx::attach_gltf_animation_config(&mut ecmd, ctx.slot, ctx.node, ctx.twin_doc);

    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, fallback_material);

    // Seed conservative bounds immediately so picking/distance checks work before async glTF completes.
    let (seed_center, seed_size) = if let Some(tiles) = enclosure_tiles
        && !tiles.is_empty()
    {
        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);
        let mut max_w = 0.5_f32;
        for tf in &tiles {
            min_p = min_p.min(tf.translation);
            max_p = max_p.max(tf.translation);
            max_w = max_w
                .max(tf.scale.x.abs() * 1.5)
                .max(tf.scale.z.abs() * 5.0);
        }
        let c = (min_p + max_p) * 0.5;
        let s = (max_p - min_p).max(Vec3::splat(0.2)) + Vec3::splat(max_w * 0.5);
        (c.into(), s.into())
    } else {
        (
            world_transform.translation.into(),
            [
                local_scale.x.abs().max(0.2),
                local_scale.y.abs().max(0.2),
                local_scale.z.abs().max(0.2),
            ],
        )
    };
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        NodeWorldBounds {
            center: seed_center,
            size: seed_size,
        },
    );
}

type PendingGltfPollItem<'a> = (
    Entity,
    &'a mut PendingGltfModel,
    Option<&'a PendingPbrExtUpgrade>,
    Option<&'a AlphaIndexSortOrder>,
    Option<&'a NoFrustumCulling>,
    Option<&'a EnclosureWallTiles>,
);

fn mark_pending_gltf_failed(
    pending: &mut PendingGltfModel,
    fx_diagnostics: &mut Option<ResMut<FxDiagnostics>>,
    reason: &str,
) {
    pending.failed = true;
    if let Some(diags) = fx_diagnostics.as_deref_mut() {
        diags.record(
            pending.slot,
            &pending.node_id,
            FxDiagnosticCode::GltfLoadFailed,
            reason,
        );
    }
}

/// Extracts `gltfMeshNames` from a material definition, filtering out bare parent mesh aliases
/// `M` whenever the same material already targets explicit `M_primitive*` entries.
fn extract_specific_gltf_mesh_names(mat_def: &TwinMaterialDef) -> Vec<&str> {
    let raw_names: Vec<&str> = match mat_def.extra_props.get("gltfMeshNames") {
        Some(TwinPropValue::StrList(list)) => list
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect(),
        _ => Vec::new(),
    };
    raw_names
        .iter()
        .copied()
        .filter(|name| {
            if name.contains("_primitive") {
                return true;
            }
            let prefix = format!("{name}_primitive");
            !raw_names.iter().any(|other| other.starts_with(&prefix))
        })
        .collect()
}

/// Polls pending `GltfModel` entities against [`BinaryAssetHub`], [`AssetServer`], and [`ModelsMeshCache`].
#[allow(clippy::too_many_arguments)]
pub fn poll_pending_gltf_models(
    mut commands: Commands,
    asset_server: Option<Res<AssetServer>>,
    mut binary_hub: Option<ResMut<BinaryAssetHub>>,
    gltf_assets: Option<Res<Assets<Gltf>>>,
    gltf_meshes: Option<Res<Assets<GltfMesh>>>,
    mut mesh_cache: ResMut<ModelsMeshCache>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut fx_diagnostics: Option<ResMut<FxDiagnostics>>,
    mut pending_q: Query<PendingGltfPollItem<'_>>,
) {
    for (entity, mut pending, pbr_upgrade, root_alpha, root_no_frustum, enclosure_tiles) in
        &mut pending_q
    {
        if pending.instantiated || pending.failed || pending.model_url.is_empty() {
            continue;
        }

        if let Some(hub) = binary_hub.as_deref()
            && hub.is_failed(&pending.model_url)
        {
            let url = pending.model_url.clone();
            mark_pending_gltf_failed(
                &mut pending,
                &mut fx_diagnostics,
                &format!("模型二进制资源解析失败: {url}"),
            );
            continue;
        }

        let decoded_geometry = if let Some(bytes) = binary_hub
            .as_deref()
            .and_then(|hub| hub.get_geometry_blob(&pending.model_url))
        {
            match mesh_cache.get_or_decode(&pending.model_url, bytes, &mut meshes) {
                Ok(entry) => {
                    if let Some(hub) = binary_hub.as_deref_mut() {
                        hub.evict_geometry_blob(&pending.model_url);
                    }
                    Some(Ok(entry))
                }
                Err(err) => {
                    if let Some(hub) = binary_hub.as_deref_mut() {
                        hub.evict_geometry_blob(&pending.model_url);
                        hub.mark_failed(&pending.model_url);
                    }
                    Some(Err(err))
                }
            }
        } else {
            mesh_cache.get(&pending.model_url).cloned().map(Ok)
        };

        if let Some(result) = decoded_geometry {
            match result {
                Ok(entry) => {
                    let mat = if entry.is_point_splat {
                        materials.add(StandardMaterial {
                            base_color: Color::srgba(1.0, 1.0, 1.0, pending.opacity),
                            unlit: true,
                            cull_mode: None,
                            alpha_mode: AlphaMode::Blend,
                            ..default()
                        })
                    } else {
                        if pending.negative_det
                            && !pending.cull_flipped
                            && let Some(mut m) = materials.get_mut(&pending.fallback_material)
                        {
                            m.cull_mode = flip_cull_mode(m.cull_mode);
                            pending.cull_flipped = true;
                        }
                        pending.fallback_material.clone()
                    };
                    let mut ecmd = commands.entity(entity);
                    ecmd.try_insert((
                        Mesh3d(entry.mesh),
                        MeshMaterial3d(mat),
                        ClipLeafTarget {
                            slot: pending.slot,
                            node_id: pending.node_id.clone(),
                        },
                        NeedsBoundsSync {
                            slot: pending.slot,
                            node_id: pending.node_id.clone(),
                        },
                    ));
                    if let Some(aabb) = entry.aabb {
                        ecmd.try_insert(aabb);
                    }
                    if let Some(tel) = entry.telemetry {
                        ecmd.try_insert(tel);
                    }
                    if !pending.cast_shadows {
                        ecmd.try_insert(NotShadowCaster);
                    }
                    if !pending.receive_shadows {
                        ecmd.try_insert(NotShadowReceiver);
                    }
                    if entry.is_point_splat {
                        ecmd.try_remove::<PendingPbrExtUpgrade>();
                    }
                    pending.instantiated = true;
                }
                Err(err) => {
                    let url = pending.model_url.clone();
                    mark_pending_gltf_failed(
                        &mut pending,
                        &mut fx_diagnostics,
                        &format!("模型几何体解码失败 ({url}): {err}"),
                    );
                }
            }
            continue;
        }

        if pending.handle.is_none()
            && let Some(hub) = binary_hub.as_deref()
        {
            pending.handle = hub.resolve_gltf(&pending.model_url).cloned();
        }

        let Some(gltf_handle) = pending.handle.as_ref() else {
            continue;
        };
        let Some(server) = asset_server.as_deref() else {
            continue;
        };

        if let LoadState::Failed(err) = server.load_state(gltf_handle.id()) {
            // Gracefully handles encrypted `.glb` (B8) without panicking, while reporting visibly.
            let url = pending.model_url.clone();
            mark_pending_gltf_failed(
                &mut pending,
                &mut fx_diagnostics,
                &format!("GLTF/GLB 模型加载失败 ({url}): {err}"),
            );
        } else if matches!(server.load_state(gltf_handle.id()), LoadState::Loaded)
            || gltf_assets
                .as_deref()
                .is_some_and(|gltfs| gltfs.contains(gltf_handle))
        {
            let Some(gltfs) = gltf_assets.as_deref() else {
                continue;
            };
            let Some(gltf) = gltfs.get(gltf_handle) else {
                continue;
            };
            if let Some(scene_handle) = gltf.default_scene.as_ref().or_else(|| gltf.scenes.first())
            {
                if let Some(tiles) = enclosure_tiles {
                    for tf in &tiles.0 {
                        commands.spawn((
                            *tf,
                            Visibility::Inherited,
                            RenderLayers::layer(pending.slot),
                            ChildOf(entity),
                            WorldAssetRoot(scene_handle.clone()),
                        ));
                    }
                } else {
                    commands
                        .entity(entity)
                        .try_insert(WorldAssetRoot(scene_handle.clone()));
                }
                pending.instantiated = true;
            } else if !gltf.meshes.is_empty()
                && let Some(mesh_assets) = gltf_meshes.as_deref()
            {
                for gmesh_handle in &gltf.meshes {
                    let Some(gmesh) = mesh_assets.get(gmesh_handle) else {
                        continue;
                    };
                    for prim in &gmesh.primitives {
                        let mut mat = pending.fallback_material.clone();
                        if pending.negative_det
                            && !pending.cull_flipped
                            && let Some(base) = materials.get(&mat)
                        {
                            let mut cloned = base.clone();
                            cloned.cull_mode = flip_cull_mode(cloned.cull_mode);
                            mat = materials.add(cloned);
                        }
                        let mut child = commands.spawn((
                            Mesh3d(prim.mesh.clone()),
                            MeshMaterial3d(mat),
                            Transform::IDENTITY,
                            Visibility::Inherited,
                            RenderLayers::layer(pending.slot),
                            TwinSceneEntity {
                                slot: pending.slot,
                                layer_id: pending.node_id.clone(),
                                is_root: false,
                            },
                            ClipLeafTarget {
                                slot: pending.slot,
                                node_id: pending.node_id.clone(),
                            },
                            ChildOf(entity),
                        ));
                        if !pending.cast_shadows {
                            child.insert(NotShadowCaster);
                        }
                        if !pending.receive_shadows {
                            child.insert(NotShadowReceiver);
                        }
                        if root_no_frustum.is_some() {
                            child.insert(NoFrustumCulling);
                        }
                        if let Some(alpha) = root_alpha
                            && alpha.0 != 0
                        {
                            child.insert(AlphaIndexSortOrder(alpha.0));
                        }
                        if let Some(up) = pbr_upgrade {
                            child.insert(up.clone());
                        }
                    }
                }
                commands
                    .entity(entity)
                    .try_remove::<PendingPbrExtUpgrade>()
                    .try_insert(NeedsBoundsSync {
                        slot: pending.slot,
                        node_id: pending.node_id.clone(),
                    });
                pending.cull_flipped = pending.negative_det;
                pending.instantiated = true;
            } else {
                let url = pending.model_url.clone();
                mark_pending_gltf_failed(
                    &mut pending,
                    &mut fx_diagnostics,
                    &format!("GLTF/GLB 模型不包含可渲染网格 ({url})"),
                );
            }
        }
    }
}

type DescendantMeshQuery<'w, 's> = Query<
    'w,
    's,
    (
        Option<&'static Name>,
        Option<&'static GltfMeshName>,
        Option<&'static Mesh3d>,
        Option<&'static MeshMaterial3d<StandardMaterial>>,
        Option<&'static ChildOf>,
    ),
>;

type MatCacheKey = (AssetId<StandardMaterial>, Option<[u8; 4]>, bool);

type PendingGltfReadyItem<'a> = (
    &'a mut PendingGltfModel,
    Option<&'a GlobalTransform>,
    Option<&'a PendingPbrExtUpgrade>,
    Option<&'a NoFrustumCulling>,
    Option<&'a AlphaIndexSortOrder>,
);

/// Grouped system parameters for [`on_gltf_world_instance_ready`] to stay under Clippy's arg cap.
#[derive(SystemParam)]
pub struct GltfReadyParams<'w, 's> {
    commands: Commands<'w, 's>,
    children: Query<'w, 's, &'static Children>,
    pending_q: Query<'w, 's, PendingGltfReadyItem<'static>>,
    desc_q: DescendantMeshQuery<'w, 's>,
    materials: ResMut<'w, Assets<StandardMaterial>>,
    images: Option<ResMut<'w, Assets<Image>>>,
}

fn clone_modified_gltf_material(
    base_mat: &StandardMaterial,
    outer_neg: bool,
    tint_color: Option<Color>,
    eff_opacity: f32,
) -> StandardMaterial {
    let mut cloned = base_mat.clone();
    if outer_neg {
        cloned.cull_mode = flip_cull_mode(cloned.cull_mode);
    }
    if let Some(col) = tint_color {
        cloned.base_color = col;
    }
    if eff_opacity < 0.999 {
        let prev_a = cloned.base_color.alpha();
        cloned
            .base_color
            .set_alpha((prev_a * eff_opacity).clamp(0.0, 1.0));
        if cloned.base_color.alpha() < 0.99 {
            cloned.alpha_mode = AlphaMode::Blend;
        }
    }
    cloned
}

/// Merges multi-row `由名称控制` FlatBuffers `StrList` / `FloatList` tables
/// (`visible-mesh-names` + `visible-mesh-values`, `color-mesh-names` + `color-mesh-values`)
/// into `sub_mesh_overrides` so unexpanded GLTF sub-meshes support N-row data bindings with zero JSON.
pub fn apply_by_name_list_overrides(
    node: &TwinSceneNode,
    default_cast_shadows: bool,
    default_receive_shadows: bool,
    sub_mesh_overrides: &mut HashMap<String, GltfSubMeshOverride>,
) {
    if let (Some(TwinPropValue::StrList(names)), Some(TwinPropValue::FloatList(vals))) = (
        node.extra_props.get("visible-mesh-names"),
        node.extra_props.get("visible-mesh-values"),
    ) {
        for (raw_name, &val) in names.iter().zip(vals.iter()) {
            let key = raw_name.trim();
            if key.is_empty() {
                continue;
            }
            let is_vis = val.is_finite() && val != 0.0;
            let entry =
                sub_mesh_overrides
                    .entry(key.to_owned())
                    .or_insert_with(|| GltfSubMeshOverride {
                        visible: is_vis,
                        explicit_visibility: Some(is_vis),
                        cast_shadows: default_cast_shadows,
                        receive_shadows: default_receive_shadows,
                        opacity: 1.0,
                        always_render: false,
                        alpha_index: None,
                        vertex_tint: None,
                        override_material: None,
                        pbr_ext_upgrade: None,
                    });
            entry.visible = is_vis;
            entry.explicit_visibility = Some(is_vis);
        }
    }

    if let (Some(TwinPropValue::StrList(names)), Some(TwinPropValue::StrList(colors))) = (
        node.extra_props.get("color-mesh-names"),
        node.extra_props.get("color-mesh-values"),
    ) {
        for (raw_name, raw_hex) in names.iter().zip(colors.iter()) {
            let key = raw_name.trim();
            if key.is_empty() {
                continue;
            }
            let Some(parsed_col) = parse_hex_color(raw_hex.trim()) else {
                continue;
            };
            let entry =
                sub_mesh_overrides
                    .entry(key.to_owned())
                    .or_insert_with(|| GltfSubMeshOverride {
                        visible: true,
                        explicit_visibility: None,
                        cast_shadows: default_cast_shadows,
                        receive_shadows: default_receive_shadows,
                        opacity: 1.0,
                        always_render: false,
                        alpha_index: None,
                        vertex_tint: Some(parsed_col),
                        override_material: None,
                        pbr_ext_upgrade: None,
                    });
            entry.vertex_tint = Some(parsed_col);
        }
    }
}

#[derive(Debug, Clone)]
struct CascadedSubMeshState {
    has_any_override: bool,
    explicit_visibility: Option<bool>,
    suppress_visible: bool,
    cast_shadows: bool,
    receive_shadows: bool,
    opacity_factor: f32,
    always_render: bool,
    alpha_index: Option<i32>,
    tint_color: Option<Color>,
    override_material: Option<Handle<StandardMaterial>>,
    pbr_ext_upgrade: Option<PendingPbrExtUpgrade>,
}

impl Default for CascadedSubMeshState {
    fn default() -> Self {
        Self {
            has_any_override: false,
            explicit_visibility: None,
            suppress_visible: false,
            cast_shadows: true,
            receive_shadows: true,
            opacity_factor: 1.0,
            always_render: false,
            alpha_index: None,
            tint_color: None,
            override_material: None,
            pbr_ext_upgrade: None,
        }
    }
}

impl CascadedSubMeshState {
    fn absorb_override(&mut self, ov: &GltfSubMeshOverride) {
        self.has_any_override = true;
        if self.explicit_visibility.is_none() {
            self.explicit_visibility = ov.explicit_visibility;
        }
        if self.explicit_visibility.is_none() && !ov.visible {
            self.suppress_visible = true;
        }
        if !ov.cast_shadows {
            self.cast_shadows = false;
        }
        if !ov.receive_shadows {
            self.receive_shadows = false;
        }
        self.opacity_factor = (self.opacity_factor * ov.opacity.clamp(0.0, 1.0)).clamp(0.0, 1.0);
        if ov.always_render {
            self.always_render = true;
        }
        if self.alpha_index.is_none() {
            self.alpha_index = ov.alpha_index;
        }
        if self.tint_color.is_none() {
            self.tint_color = ov.vertex_tint;
        }
        if self.override_material.is_none() {
            self.override_material = ov.override_material.clone();
        }
        if self.pbr_ext_upgrade.is_none() {
            self.pbr_ext_upgrade = ov.pbr_ext_upgrade.clone();
        }
    }

    fn absorb_named_entry(&mut self, pending: &PendingGltfModel, key: &str) {
        if let Some(ov) = pending.sub_mesh_overrides.get(key) {
            self.absorb_override(ov);
        }
        if self.explicit_visibility.is_none()
            && let Some(vis_target) = pending.visible_mesh_name.as_deref()
            && !vis_target.is_empty()
            && vis_target == key
        {
            self.has_any_override = true;
            self.explicit_visibility = Some(pending.visible_mesh_value);
        }
        if self.tint_color.is_none()
            && let (Some(col_target), Some(col)) =
                (pending.color_mesh_name.as_deref(), pending.color_mesh_value)
            && !col_target.is_empty()
            && col_target == key
        {
            self.has_any_override = true;
            self.tint_color = Some(col);
        }
    }
}

/// Resolves per-submesh overrides and `由名称控制` (`visible-mesh-*` / `color-mesh-*`) by walking
/// the full unexpanded glTF `ChildOf` ancestor chain nearest-first from `desc` up to `world_root`.
#[allow(clippy::too_many_arguments)]
fn resolve_cascaded_sub_mesh_state<'a>(
    desc: Entity,
    world_root: Entity,
    pending_root: Entity,
    pending: &PendingGltfModel,
    parent_local_prim_key: Option<&str>,
    gltf_local_prim_key: Option<&str>,
    prim_idx_key: Option<&str>,
    is_leaf_mesh: bool,
    mut lookup_node: impl FnMut(Entity) -> Option<(Option<&'a str>, Option<&'a str>, Option<Entity>)>,
) -> CascadedSubMeshState {
    let mut state = CascadedSubMeshState::default();
    let Some((self_name, self_gname, first_parent)) = lookup_node(desc) else {
        return state;
    };

    // Depth 0 (`desc` itself): primitive-specific keys first, followed by own `Name`
    // and own `GltfMeshName` (checking `sub_mesh_overrides` before singular legacy mirrors).
    for prim_key in [parent_local_prim_key, gltf_local_prim_key]
        .into_iter()
        .flatten()
    {
        state.absorb_named_entry(pending, prim_key);
    }
    if let Some(n) = self_name {
        state.absorb_named_entry(pending, n);
    }
    if let Some(gn) = self_gname
        && Some(gn) != self_name
    {
        state.absorb_named_entry(pending, gn);
    }

    // Depth 1..N: walk multi-level unexpanded glTF ancestor groups up to `world_root` / `pending_root`.
    let mut cur_opt = first_parent;
    for _ in 0..64 {
        let Some(anc) = cur_opt else { break };
        if anc == world_root || anc == pending_root {
            break;
        }
        let Some((anc_name, anc_gname, next_parent)) = lookup_node(anc) else {
            break;
        };
        if let Some(n) = anc_name {
            state.absorb_named_entry(pending, n);
        }
        if let Some(gn) = anc_gname
            && Some(gn) != anc_name
        {
            state.absorb_named_entry(pending, gn);
        }
        cur_opt = next_parent;
    }

    if is_leaf_mesh {
        if let Some(pk) = prim_idx_key
            && let Some(ov) = pending.sub_mesh_overrides.get(pk)
        {
            state.absorb_override(ov);
        }
        if let Some(ov) = pending.sub_mesh_overrides.get("*") {
            state.absorb_override(ov);
        }
    }

    state
}

/// Applies `RenderLayers`, `TwinSceneEntity`, negative-determinant `cull_mode` inversion,
/// `show-children`, `visible-mesh-*`, `color-mesh-*` (with full multi-level ancestor cascading),
/// shadow flags, `AlphaIndexSortOrder`, and `ClipLeafTarget` once a spawned `WorldAssetRoot`
/// finishes instantiating (`WorldInstanceReady`).
pub fn on_gltf_world_instance_ready(
    scene_ready: On<WorldInstanceReady>,
    mut params: GltfReadyParams<'_, '_>,
) {
    let world_root = scene_ready.entity;
    let pending_root = if params.pending_q.contains(world_root) {
        world_root
    } else if let Ok((_, _, _, _, Some(rel))) = params.desc_q.get(world_root)
        && params.pending_q.contains(rel.parent())
    {
        rel.parent()
    } else {
        return;
    };
    let Ok((mut pending, root_gt, root_pbr_up, root_no_frustum_cull, root_alpha)) =
        params.pending_q.get_mut(pending_root)
    else {
        return;
    };

    let outer_neg =
        root_gt.is_some_and(|gt| gt.affine().matrix3.determinant() < 0.0) || pending.negative_det;
    let mut cloned_mat_cache: HashMap<MatCacheKey, Handle<StandardMaterial>> = HashMap::new();
    let mut upgraded_images: HashSet<AssetId<Image>> = HashSet::new();
    let mut mesh_index: usize = 0;
    let mut local_prim_counts: HashMap<Entity, usize> = HashMap::new();

    for desc in params.children.iter_descendants(world_root) {
        let mut dcmd = params.commands.entity(desc);
        dcmd.insert((
            RenderLayers::layer(pending.slot),
            TwinSceneEntity {
                slot: pending.slot,
                layer_id: pending.node_id.clone(),
                is_root: false,
            },
        ));
        if !pending.cast_shadows {
            dcmd.insert(NotShadowCaster);
        }
        if !pending.receive_shadows {
            dcmd.insert(NotShadowReceiver);
        }

        let Ok((_, gltf_mesh_name, mesh3d, mat3d, parent_rel)) = params.desc_q.get(desc) else {
            continue;
        };
        if let Some(mat_h) = mat3d
            && let Some(images) = params.images.as_deref_mut()
            && let Some(mat) = params.materials.get(&mat_h.0)
        {
            for tex_h in [
                mat.base_color_texture.as_ref(),
                mat.emissive_texture.as_ref(),
                mat.metallic_roughness_texture.as_ref(),
                mat.normal_map_texture.as_ref(),
                mat.occlusion_texture.as_ref(),
            ]
            .into_iter()
            .flatten()
            {
                if upgraded_images.insert(tex_h.id())
                    && images
                        .get(tex_h)
                        .is_some_and(is_image_eligible_for_mip_chain)
                    && let Some(mut img) = images.get_mut(tex_h)
                {
                    ensure_image_mip_chain_and_anisotropy(&mut img, 8);
                }
            }
        }

        let parent_name = parent_rel.and_then(|rel| {
            params
                .desc_q
                .get(rel.parent())
                .ok()
                .and_then(|(pname, _, _, _, _)| pname.map(Name::as_str))
        });
        let prim_idx_key = mesh3d.is_some().then(|| format!("__prim_idx:{mesh_index}"));
        let (parent_local_prim_key, gltf_local_prim_key) = if mesh3d.is_some() {
            let local_idx = parent_rel.map(|rel| {
                let counter = local_prim_counts.entry(rel.parent()).or_insert(0);
                let idx = *counter;
                *counter += 1;
                idx
            });
            let p_key = parent_name
                .zip(local_idx)
                .map(|(pn, idx)| format!("{pn}_primitive{idx}"));
            let g_key = gltf_mesh_name.and_then(|gn| {
                let idx = local_idx.unwrap_or(0);
                (parent_name != Some(gn.0.as_str())).then(|| format!("{}_primitive{idx}", gn.0))
            });
            (p_key, g_key)
        } else {
            (None, None)
        };

        let cascaded = resolve_cascaded_sub_mesh_state(
            desc,
            world_root,
            pending_root,
            &pending,
            parent_local_prim_key.as_deref(),
            gltf_local_prim_key.as_deref(),
            prim_idx_key.as_deref(),
            mesh3d.is_some(),
            |ent| {
                params.desc_q.get(ent).ok().map(|(n, gn, _, _, rel)| {
                    (
                        n.map(Name::as_str),
                        gn.map(|g| g.0.as_str()),
                        rel.map(ChildOf::parent),
                    )
                })
            },
        );

        if mesh3d.is_some() {
            dcmd.insert(ClipLeafTarget {
                slot: pending.slot,
                node_id: pending.node_id.clone(),
            });
            if let Some(up) = cascaded.pbr_ext_upgrade.as_ref().or(root_pbr_up) {
                dcmd.insert(up.clone());
            }
            if root_no_frustum_cull.is_some() || cascaded.always_render {
                dcmd.insert(NoFrustumCulling);
            }
            let eff_alpha_index = cascaded
                .alpha_index
                .or_else(|| root_alpha.map(|a| a.0))
                .unwrap_or(0);
            if eff_alpha_index != 0 {
                dcmd.insert(AlphaIndexSortOrder(eff_alpha_index));
            }
            if !pending.show_sub_elements && mesh_index > 0 {
                dcmd.insert(Visibility::Hidden);
            }
            if cascaded.has_any_override {
                if let Some(exp_vis) = cascaded.explicit_visibility {
                    // Must use `Visibility::Inherited` (never `Visibility::Visible`!) so hiding the
                    // `场景模型` root or parent `模型组`/`模型层` still hides every descendant submesh.
                    dcmd.insert(if exp_vis {
                        Visibility::Inherited
                    } else {
                        Visibility::Hidden
                    });
                } else if cascaded.suppress_visible {
                    dcmd.insert(Visibility::Hidden);
                }
                if !cascaded.cast_shadows {
                    dcmd.insert(NotShadowCaster);
                }
                if !cascaded.receive_shadows {
                    dcmd.insert(NotShadowReceiver);
                }
            }
            mesh_index += 1;
        }

        let tint_color = cascaded.tint_color;
        let eff_opacity = if cascaded.has_any_override {
            (pending.opacity * cascaded.opacity_factor).clamp(0.0, 1.0)
        } else {
            pending.opacity
        };
        let needs_opacity = eff_opacity < 0.999;
        let sub_mat_override = cascaded.override_material;

        if let Some(explicit_mat) = sub_mat_override
            && mesh3d.is_some()
        {
            let gltf_orig_mat = mat3d.and_then(|h| params.materials.get(&h.0)).cloned();
            let needs_tex_inherit = gltf_orig_mat.as_ref().is_some_and(|orig| {
                params.materials.get(&explicit_mat).is_some_and(|ov| {
                    (ov.base_color_texture.is_none() && orig.base_color_texture.is_some())
                        || (ov.normal_map_texture.is_none() && orig.normal_map_texture.is_some())
                        || (ov.metallic_roughness_texture.is_none()
                            && orig.metallic_roughness_texture.is_some())
                        || (ov.emissive_texture.is_none() && orig.emissive_texture.is_some())
                        || (ov.occlusion_texture.is_none() && orig.occlusion_texture.is_some())
                })
            });
            if !outer_neg && tint_color.is_none() && !needs_opacity && !needs_tex_inherit {
                dcmd.insert(MeshMaterial3d(explicit_mat));
            } else if let Some(base_mat) = params.materials.get(&explicit_mat) {
                let mut cloned =
                    clone_modified_gltf_material(base_mat, outer_neg, tint_color, eff_opacity);
                if let Some(orig) = gltf_orig_mat {
                    if cloned.base_color_texture.is_none() {
                        cloned.base_color_texture = orig.base_color_texture;
                        cloned.base_color_channel = orig.base_color_channel;
                    }
                    if cloned.normal_map_texture.is_none() {
                        cloned.normal_map_texture = orig.normal_map_texture;
                        cloned.normal_map_channel = orig.normal_map_channel;
                    }
                    if cloned.metallic_roughness_texture.is_none() {
                        cloned.metallic_roughness_texture = orig.metallic_roughness_texture;
                        cloned.metallic_roughness_channel = orig.metallic_roughness_channel;
                    }
                    if cloned.emissive_texture.is_none() && orig.emissive_texture.is_some() {
                        cloned.emissive_texture = orig.emissive_texture;
                        cloned.emissive_channel = orig.emissive_channel;
                        if cloned
                            .emissive
                            .red
                            .max(cloned.emissive.green)
                            .max(cloned.emissive.blue)
                            <= 1e-6
                        {
                            cloned.emissive = orig.emissive;
                        }
                    }
                    if cloned.occlusion_texture.is_none() {
                        cloned.occlusion_texture = orig.occlusion_texture;
                        cloned.occlusion_channel = orig.occlusion_channel;
                    }
                }
                dcmd.insert(MeshMaterial3d(params.materials.add(cloned)));
            }
        } else if pending.override_material && mesh3d.is_some() {
            let gltf_orig_mat = (!pending.is_water_material)
                .then(|| mat3d.and_then(|h| params.materials.get(&h.0)).cloned())
                .flatten();
            let needs_tex_inherit = gltf_orig_mat.as_ref().is_some_and(|orig| {
                params
                    .materials
                    .get(&pending.fallback_material)
                    .is_some_and(|ov| {
                        (ov.base_color_texture.is_none() && orig.base_color_texture.is_some())
                            || (ov.normal_map_texture.is_none()
                                && orig.normal_map_texture.is_some())
                            || (ov.metallic_roughness_texture.is_none()
                                && orig.metallic_roughness_texture.is_some())
                            || (ov.emissive_texture.is_none() && orig.emissive_texture.is_some())
                            || (ov.occlusion_texture.is_none() && orig.occlusion_texture.is_some())
                    })
            });
            if pending.is_water_material
                || (!outer_neg && tint_color.is_none() && !needs_tex_inherit)
            {
                dcmd.insert(MeshMaterial3d(pending.fallback_material.clone()));
            } else if needs_tex_inherit
                && let Some(base_mat) = params.materials.get(&pending.fallback_material)
            {
                let mut cloned = clone_modified_gltf_material(base_mat, outer_neg, tint_color, 1.0);
                if let Some(orig) = gltf_orig_mat {
                    if cloned.base_color_texture.is_none() {
                        cloned.base_color_texture = orig.base_color_texture;
                        cloned.base_color_channel = orig.base_color_channel;
                    }
                    if cloned.normal_map_texture.is_none() {
                        cloned.normal_map_texture = orig.normal_map_texture;
                        cloned.normal_map_channel = orig.normal_map_channel;
                    }
                    if cloned.metallic_roughness_texture.is_none() {
                        cloned.metallic_roughness_texture = orig.metallic_roughness_texture;
                        cloned.metallic_roughness_channel = orig.metallic_roughness_channel;
                    }
                    if cloned.emissive_texture.is_none() && orig.emissive_texture.is_some() {
                        cloned.emissive_texture = orig.emissive_texture;
                        cloned.emissive_channel = orig.emissive_channel;
                        if cloned
                            .emissive
                            .red
                            .max(cloned.emissive.green)
                            .max(cloned.emissive.blue)
                            <= 1e-6
                        {
                            cloned.emissive = orig.emissive;
                        }
                    }
                    if cloned.occlusion_texture.is_none() {
                        cloned.occlusion_texture = orig.occlusion_texture;
                        cloned.occlusion_channel = orig.occlusion_channel;
                    }
                }
                dcmd.insert(MeshMaterial3d(params.materials.add(cloned)));
            } else {
                let tint_key = tint_color.map(|c| {
                    let s = c.to_srgba();
                    [
                        (s.red * 255.0) as u8,
                        (s.green * 255.0) as u8,
                        (s.blue * 255.0) as u8,
                        (s.alpha * 255.0) as u8,
                    ]
                });
                let base_id = pending.fallback_material.id();
                let cache_key = (base_id, tint_key, outer_neg);
                let next_handle = if let Some(cached) = cloned_mat_cache.get(&cache_key) {
                    cached.clone()
                } else if let Some(base_mat) = params.materials.get(&pending.fallback_material) {
                    let cloned = clone_modified_gltf_material(base_mat, outer_neg, tint_color, 1.0);
                    let added = params.materials.add(cloned);
                    cloned_mat_cache.insert(cache_key, added.clone());
                    added
                } else {
                    pending.fallback_material.clone()
                };
                dcmd.insert(MeshMaterial3d(next_handle));
            }
        } else if (outer_neg || tint_color.is_some() || needs_opacity)
            && let Some(mat_handle) = mat3d
        {
            let tint_key = tint_color.map(|c| {
                let s = c.to_srgba();
                [
                    (s.red * 255.0) as u8,
                    (s.green * 255.0) as u8,
                    (s.blue * 255.0) as u8,
                    (s.alpha * 255.0) as u8,
                ]
            });
            let cache_key = (mat_handle.0.id(), tint_key, outer_neg);
            let next_handle = if let Some(cached) = cloned_mat_cache.get(&cache_key) {
                cached.clone()
            } else if let Some(base_mat) = params.materials.get(&mat_handle.0) {
                let cloned =
                    clone_modified_gltf_material(base_mat, outer_neg, tint_color, eff_opacity);
                let added = params.materials.add(cloned);
                cloned_mat_cache.insert(cache_key, added.clone());
                added
            } else {
                continue;
            };
            dcmd.insert(MeshMaterial3d(next_handle));
        }
    }

    if outer_neg {
        pending.cull_flipped = true;
    }

    params
        .commands
        .entity(pending_root)
        .remove::<PendingPbrExtUpgrade>()
        .insert(NeedsBoundsSync {
            slot: pending.slot,
            node_id: pending.node_id.clone(),
        });
}

/// Computes true world-space union AABBs for newly loaded `GltfModel` hierarchies in `PostUpdate`
/// after `TransformSystems::Propagate` and updates [`NodeVisualRegistry`], [`crate::models::physics::ModelPhysicsBody`],
/// and auto-sized [`crate::models::room_culling::RoomVolume`] bounds.
#[allow(clippy::type_complexity)]
pub fn sync_gltf_world_bounds(
    mut commands: Commands,
    mut visual_registry: ResMut<NodeVisualRegistry>,
    meshes: Res<Assets<Mesh>>,
    children: Query<&Children>,
    mut pending_roots: Query<(
        Entity,
        &NeedsBoundsSync,
        Option<&GlobalTransform>,
        Option<&mut crate::models::physics::ModelPhysicsBody>,
        Option<&mut crate::models::room_culling::RoomVolume>,
    )>,
    mesh_transforms: Query<(
        &Mesh3d,
        &GlobalTransform,
        Option<&bevy::camera::primitives::Aabb>,
    )>,
) {
    for (root, sync, root_gt, phys_body, room_vol) in &mut pending_roots {
        let inv_root = root_gt.map_or(bevy::math::Affine3A::IDENTITY, |gt| gt.affine().inverse());
        let mut min_pt = Vec3::splat(f32::INFINITY);
        let mut max_pt = Vec3::splat(f32::NEG_INFINITY);
        let mut local_min = Vec3::splat(f32::INFINITY);
        let mut local_max = Vec3::splat(f32::NEG_INFINITY);
        let mut found_any = false;

        let mut accumulate = |entity: Entity| {
            let Ok((mesh3d, gt, cached_aabb)) = mesh_transforms.get(entity) else {
                return;
            };
            let Some(aabb) = meshes
                .get(&mesh3d.0)
                .and_then(|m| m.get_aabb())
                .or_else(|| cached_aabb.copied())
            else {
                return;
            };
            let c = Vec3::from(aabb.center);
            let h = Vec3::from(aabb.half_extents);
            for sx in [-1.0_f32, 1.0] {
                for sy in [-1.0_f32, 1.0] {
                    for sz in [-1.0_f32, 1.0] {
                        let local_corner = c + Vec3::new(h.x * sx, h.y * sy, h.z * sz);
                        let world_corner = gt.transform_point(local_corner);
                        if world_corner.is_finite() {
                            min_pt = min_pt.min(world_corner);
                            max_pt = max_pt.max(world_corner);
                            let root_local = inv_root.transform_point3(world_corner);
                            if root_local.is_finite() {
                                local_min = local_min.min(root_local);
                                local_max = local_max.max(root_local);
                            }
                            found_any = true;
                        }
                    }
                }
            }
        };

        accumulate(root);
        for desc in children.iter_descendants(root) {
            accumulate(desc);
        }

        if found_any {
            let center = (min_pt + max_pt) * 0.5;
            let ext = (max_pt - min_pt).max(Vec3::splat(0.05));
            visual_registry.set_world_bounds(
                sync.slot,
                &sync.node_id,
                NodeWorldBounds {
                    center: center.into(),
                    size: ext.into(),
                },
            );
            if let Some(mut body) = phys_body {
                body.half_extents = (ext * 0.5).max(Vec3::splat(0.05));
            }
            if let Some(mut room) = room_vol
                && room.auto_sync_bounds
                && local_min.is_finite()
                && local_max.is_finite()
            {
                room.local_center = (local_min + local_max) * 0.5;
                room.half_extents = ((local_max - local_min) * 0.5).max(Vec3::splat(0.25));
                room.auto_sync_bounds = false;
            }
        }

        commands.entity(root).try_remove::<NeedsBoundsSync>();
    }
}

/// Advances [`GltfPreheatWarmup`] frames once a `GltfModel` finishes instantiating,
/// removing temporary warmup [`NoFrustumCulling`] while preserving authored `always-render` overrides.
#[allow(clippy::type_complexity)]
pub fn tick_gltf_preheat_warmup(
    mut commands: Commands,
    children: Query<&Children>,
    desc_names: Query<(
        Option<&Name>,
        Option<&GltfMeshName>,
        Option<&Mesh3d>,
        Option<&ChildOf>,
    )>,
    mut warmups: Query<(Entity, &PendingGltfModel, &mut GltfPreheatWarmup)>,
) {
    for (root, pending, mut warmup) in &mut warmups {
        if !pending.instantiated && !pending.failed {
            continue;
        }
        if warmup.remaining_frames > 0 && !pending.failed {
            warmup.remaining_frames -= 1;
            continue;
        }
        let mut rcmd = commands.entity(root);
        rcmd.try_remove::<GltfPreheatWarmup>();
        if !warmup.keep_always_render {
            rcmd.try_remove::<NoFrustumCulling>();
            let mut local_prim_counts: HashMap<Entity, usize> = HashMap::new();
            let mut mesh_index: usize = 0;
            for desc in children.iter_descendants(root) {
                let keep_sub =
                    desc_names
                        .get(desc)
                        .ok()
                        .is_some_and(|(_, gname, mesh3d, parent_rel)| {
                            let parent_name = parent_rel
                                .and_then(|rel| desc_names.get(rel.parent()).ok())
                                .and_then(|(pn, _, _, _)| pn.map(Name::as_str));
                            let prim_idx_key =
                                mesh3d.is_some().then(|| format!("__prim_idx:{mesh_index}"));
                            let (parent_local_prim_key, gltf_local_prim_key) = if mesh3d.is_some() {
                                mesh_index += 1;
                                let local_idx = parent_rel.map(|rel| {
                                    let counter =
                                        local_prim_counts.entry(rel.parent()).or_insert(0);
                                    let idx = *counter;
                                    *counter += 1;
                                    idx
                                });
                                let p_key = parent_name
                                    .zip(local_idx)
                                    .map(|(pn, idx)| format!("{pn}_primitive{idx}"));
                                let g_key = gname.and_then(|gn| {
                                    let idx = local_idx.unwrap_or(0);
                                    (parent_name != Some(gn.0.as_str()))
                                        .then(|| format!("{}_primitive{idx}", gn.0))
                                });
                                (p_key, g_key)
                            } else {
                                (None, None)
                            };
                            resolve_cascaded_sub_mesh_state(
                                desc,
                                root,
                                root,
                                pending,
                                parent_local_prim_key.as_deref(),
                                gltf_local_prim_key.as_deref(),
                                prim_idx_key.as_deref(),
                                mesh3d.is_some(),
                                |ent| {
                                    desc_names.get(ent).ok().map(|(n, gn, _, rel)| {
                                        (
                                            n.map(Name::as_str),
                                            gn.map(|g| g.0.as_str()),
                                            rel.map(ChildOf::parent),
                                        )
                                    })
                                },
                            )
                            .always_render
                        });
                if !keep_sub {
                    commands.entity(desc).try_remove::<NoFrustumCulling>();
                }
            }
        }
    }
}

/// Explicitly registers all Bevy types spawned by `bevy_gltf`'s `WorldAsset` scenes so
/// `WorldAssetSpawner` succeeds without enabling `bevy/reflect_auto_register`.
pub fn register_gltf_reflect_types(app: &mut App) {
    app.register_type::<Name>()
        .register_type::<Transform>()
        .register_type::<GlobalTransform>()
        .register_type::<TransformTreeChanged>()
        .register_type::<Visibility>()
        .register_type::<InheritedVisibility>()
        .register_type::<ViewVisibility>()
        .register_type::<bevy::camera::visibility::VisibilityClass>()
        .register_type::<bevy::camera::visibility::NoFrustumCulling>()
        .register_type::<bevy::camera::visibility::DynamicSkinnedMeshBounds>()
        .register_type::<bevy::camera::primitives::Aabb>()
        .register_type::<Mesh3d>()
        .register_type::<MeshMaterial3d<StandardMaterial>>()
        .register_type::<bevy::mesh::skinning::SkinnedMesh>()
        .register_type::<bevy::mesh::morph::MeshMorphWeights>()
        .register_type::<bevy::mesh::morph::MorphWeights>()
        .register_type::<AnimationPlayer>()
        .register_type::<AnimationTransitions>()
        .register_type::<bevy::animation::AnimationTargetId>()
        .register_type::<bevy::animation::AnimatedBy>()
        .register_type::<Children>()
        .register_type::<ChildOf>()
        .register_type::<bevy::gltf::GltfSceneName>()
        .register_type::<bevy::gltf::GltfMeshName>()
        .register_type::<bevy::gltf::GltfMaterialName>()
        .register_type::<bevy::gltf::GltfExtras>()
        .register_type::<bevy::gltf::GltfSceneExtras>()
        .register_type::<bevy::gltf::GltfMeshExtras>()
        .register_type::<bevy::gltf::GltfMaterialExtras>()
        .register_type::<DirectionalLight>()
        .register_type::<PointLight>()
        .register_type::<SpotLight>()
        .register_type::<bevy::light::CascadeShadowConfig>()
        .register_type::<bevy::camera::Camera3d>()
        .register_type::<bevy::camera::Projection>()
        .register_type::<bevy::camera::Camera>()
        .register_type::<bevy::camera::CameraMainTextureUsages>()
        .register_type::<bevy::camera::RenderTarget>()
        .register_type::<bevy::camera::primitives::Frustum>()
        .register_type::<bevy::camera::primitives::CascadesFrusta>()
        .register_type::<bevy::camera::primitives::CubemapFrusta>()
        .register_type::<bevy::camera::visibility::VisibleEntities>()
        .register_type::<bevy::light::Cascades>()
        .register_type::<bevy::camera::visibility::CascadesVisibleEntities>()
        .register_type::<bevy::camera::visibility::CubemapVisibleEntities>()
        .register_type::<bevy::camera::visibility::VisibleMeshEntities>();
}

#[cfg(test)]
mod tests {
    use super::{
        NeedsBoundsSync, PendingGltfModel, flip_cull_mode, on_gltf_world_instance_ready,
        sync_gltf_world_bounds,
    };
    use crate::{
        fx::FxDiagnostics,
        models::{clipping::ClipLeafTarget, mesh_formats::ModelsMeshCache},
        registry::NodeVisualRegistry,
        scene3d::TwinSceneEntity,
    };
    use bevy::{
        camera::visibility::RenderLayers,
        gltf::GltfMeshName,
        prelude::*,
        render::render_resource::Face,
        world_serialization::{WorldAsset, WorldAssetRoot, WorldSerializationPlugin},
    };
    use digitaltwin_scene::{TwinNodeKind, TwinPropValue, TwinSceneDocument, TwinSceneNode};

    #[test]
    fn flip_cull_mode_inverts_back_and_front_only() {
        assert_eq!(flip_cull_mode(Some(Face::Back)), Some(Face::Front));
        assert_eq!(flip_cull_mode(Some(Face::Front)), Some(Face::Back));
        assert_eq!(flip_cull_mode(None), None);
    }

    #[test]
    fn world_instance_ready_applies_render_layers_negative_cull_visibility_tint_and_bounds() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);
        app.add_systems(
            PostUpdate,
            sync_gltf_world_bounds.after(TransformSystems::Propagate),
        );

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(2.0, 4.0, 6.0));
        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        sub_world.spawn((
            Mesh3d(mesh_h.clone()),
            MeshMaterial3d(mat_h.clone()),
            GltfMeshName("TintedPart".to_owned()),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        sub_world.spawn((
            Mesh3d(mesh_h),
            MeshMaterial3d(mat_h.clone()),
            GltfMeshName("HiddenPart".to_owned()),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));

        let root = app
            .world_mut()
            .spawn((
                WorldAssetRoot(world_asset_h),
                Transform::from_translation(Vec3::new(10.0, 0.0, 0.0))
                    .with_scale(Vec3::new(1.0, 1.0, -1.0)),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 3,
                    node_id: "gltf-guizhou".to_owned(),
                    model_url: "/kits/assets/guizhou.glb".to_owned(),
                    handle: None,
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: Some("HiddenPart".to_owned()),
                    visible_mesh_value: false,
                    color_mesh_name: Some("TintedPart".to_owned()),
                    color_mesh_value: Some(Color::srgb(1.0, 0.0, 0.0)),
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: true,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: mat_h,
                    sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
                },
            ))
            .id();

        // Run a couple updates so WorldAssetSpawner spawns the instance, fires WorldInstanceReady,
        // and PostUpdate syncs world bounds.
        app.update();
        app.update();
        app.update();

        let children = app
            .world()
            .entity(root)
            .get::<Children>()
            .expect("spawned gltf instance children");
        let mut found_tinted = None;
        let mut found_hidden = None;
        for desc in children.iter() {
            let ent = app.world().entity(desc);
            if let Some(name) = ent.get::<GltfMeshName>() {
                if name.0 == "TintedPart" {
                    found_tinted = Some(desc);
                } else if name.0 == "HiddenPart" {
                    found_hidden = Some(desc);
                }
            }
        }
        let child_tinted = found_tinted.expect("TintedPart spawned");
        let child_hidden = found_hidden.expect("HiddenPart spawned");

        // Both descendants received RenderLayers::layer(3) and TwinSceneEntity.
        assert_eq!(
            app.world()
                .entity(child_tinted)
                .get::<RenderLayers>()
                .expect("render layer"),
            &RenderLayers::layer(3)
        );
        assert_eq!(
            app.world()
                .entity(child_tinted)
                .get::<TwinSceneEntity>()
                .expect("marker")
                .layer_id,
            "gltf-guizhou"
        );
        assert_eq!(
            *app.world()
                .entity(child_hidden)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );

        let updated_mat_handle = &app
            .world()
            .entity(child_tinted)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("tinted mat")
            .0;
        let updated_mat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(updated_mat_handle)
            .expect("material");
        assert_eq!(updated_mat.cull_mode, Some(Face::Front));
        assert_eq!(updated_mat.base_color, Color::srgb(1.0, 0.0, 0.0));

        // PostUpdate sync_gltf_world_bounds populated NodeVisualRegistry and removed NeedsBoundsSync.
        assert!(app.world().entity(root).get::<NeedsBoundsSync>().is_none());
        let bounds = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(3, "gltf-guizhou")
            .and_then(|r| r.world_bounds)
            .expect("synced AABB");
        assert!((bounds.center[0] - 10.0).abs() < 1e-4);
        assert!((bounds.size[0] - 2.0).abs() < 1e-4);
        assert!((bounds.size[1] - 4.0).abs() < 1e-4);
        assert!((bounds.size[2] - 6.0).abs() < 1e-4);
    }

    #[test]
    fn poll_pending_gltf_models_decodes_extensionless_api_project_assets_geometry_blobs() {
        use super::poll_pending_gltf_models;
        use crate::{asset_hub::BinaryAssetHub, models::mesh_formats::ModelsMeshCache};
        use bevy::gltf::{Gltf, GltfMesh};
        use bevy::platform::collections::HashMap;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<ModelsMeshCache>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<Gltf>();
        app.init_asset::<GltfMesh>();
        app.add_systems(Update, poll_pending_gltf_models);

        let obj_url = "/api/project-assets/deadbeef0001/model/obj";
        let mut pending = HashMap::new();
        pending.insert(
            obj_url.to_owned(),
            (
                "model/obj".to_owned(),
                b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n".to_vec(),
            ),
        );
        let mut imgs = Assets::<Image>::default();
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut imgs);

        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 0,
                    node_id: "ext-obj".to_owned(),
                    model_url: obj_url.to_owned(),
                    handle: None,
                    instantiated: false,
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
                    fallback_material: mat_h,
                    sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
                },
            ))
            .id();

        app.update();

        let pending_state = app
            .world()
            .entity(root)
            .get::<PendingGltfModel>()
            .expect("pending");
        assert!(pending_state.instantiated);
        assert!(!pending_state.failed);
        let first_mesh_id = app
            .world()
            .entity(root)
            .get::<Mesh3d>()
            .expect("mesh3d")
            .0
            .id();

        // Raw geometry blob must be evicted once decoded into ModelsMeshCache,
        // while byte-length metadata stays available for fingerprinting/telemetry.
        let hub = app.world().resource::<BinaryAssetHub>();
        assert!(hub.get_geometry_blob(obj_url).is_none());
        assert_eq!(
            hub.geometry_blob_len(obj_url),
            Some(b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n".len())
        );

        // A second entity spawned after raw blob eviction must reuse ModelsMeshCache.
        let mat_h2 = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let root2 = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 0,
                    node_id: "ext-obj-2".to_owned(),
                    model_url: obj_url.to_owned(),
                    handle: None,
                    instantiated: false,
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
                    fallback_material: mat_h2,
                    sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
                },
            ))
            .id();
        app.update();
        let second_mesh_id = app
            .world()
            .entity(root2)
            .get::<Mesh3d>()
            .expect("second mesh3d from ModelsMeshCache")
            .0
            .id();
        assert_eq!(first_mesh_id, second_mesh_id);
    }

    fn make_gltf_ready_test_app() -> App {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Name>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);
        app
    }

    #[test]
    fn explicit_pbr_material_override_replaces_gltf_material_without_double_opacity() {
        let mut app = make_gltf_ready_test_app();

        let embedded_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(0.1, 0.9, 0.2, 1.0),
                ..default()
            });
        let override_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(0.85, 0.2, 0.15, 0.5),
                alpha_mode: AlphaMode::Blend,
                ..default()
            });
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let mut scene_world = World::new();
        scene_world.spawn((
            Name::new("BodyMesh"),
            Mesh3d(mesh_h),
            MeshMaterial3d(embedded_mat.clone()),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(scene_world));

        let root = app
            .world_mut()
            .spawn((
                WorldAssetRoot(world_asset_h),
                Transform::default(),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 0,
                    node_id: "gltf-override-pbr".to_owned(),
                    model_url: "/kits/assets/house.glb".to_owned(),
                    handle: None,
                    instantiated: true,
                    failed: false,
                    show_sub_elements: true,
                    visible_mesh_name: None,
                    visible_mesh_value: true,
                    color_mesh_name: None,
                    color_mesh_value: None,
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 0.5,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: true,
                    is_water_material: false,
                    fallback_material: override_mat.clone(),
                    sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
                },
            ))
            .id();

        app.update();
        app.update();

        let mat_ids: Vec<_> = app
            .world_mut()
            .query::<&MeshMaterial3d<StandardMaterial>>()
            .iter(app.world())
            .map(|m| m.0.id())
            .collect();
        assert_eq!(mat_ids, vec![override_mat.id()]);
        let assigned = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&override_mat)
            .expect("override mat exists");
        assert!((assigned.base_color.alpha() - 0.5).abs() < 1e-4);
        assert!(app.world().entity(root).get::<PendingGltfModel>().is_some());
    }

    #[test]
    fn explicit_water_material_override_preserves_registered_water_handle() {
        let mut app = make_gltf_ready_test_app();

        let embedded_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(0.6, 0.6, 0.6, 1.0),
                ..default()
            });
        let water_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(0.1, 0.4, 0.55, 0.8),
                cull_mode: None,
                ..default()
            });
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let mut scene_world = World::new();
        scene_world.spawn((
            Name::new("WaterSurface"),
            Mesh3d(mesh_h),
            MeshMaterial3d(embedded_mat),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(scene_world));

        app.world_mut().spawn((
            WorldAssetRoot(world_asset_h),
            Transform::from_scale(Vec3::new(1.0, 1.0, -1.0)),
            GlobalTransform::default(),
            PendingGltfModel {
                slot: 0,
                node_id: "gltf-override-water".to_owned(),
                model_url: "/kits/assets/pool.glb".to_owned(),
                handle: None,
                instantiated: true,
                failed: false,
                show_sub_elements: true,
                visible_mesh_name: None,
                visible_mesh_value: true,
                color_mesh_name: None,
                color_mesh_value: None,
                cast_shadows: true,
                receive_shadows: true,
                opacity: 0.7,
                negative_det: true,
                cull_flipped: false,
                override_material: true,
                is_water_material: true,
                fallback_material: water_mat.clone(),
                sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
            },
        ));

        app.update();
        app.update();

        let mat_ids: Vec<_> = app
            .world_mut()
            .query::<&MeshMaterial3d<StandardMaterial>>()
            .iter(app.world())
            .map(|m| m.0.id())
            .collect();
        assert_eq!(mat_ids, vec![water_mat.id()]);
    }

    #[test]
    fn multi_row_by_name_list_overrides_control_multiple_unexpanded_gltf_submeshes() {
        use digitaltwin_scene::{TwinPropValue, TwinSceneNode};

        let mut app = make_gltf_ready_test_app();
        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::WHITE,
                ..default()
            });
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let mut scene_world = World::new();
        scene_world.spawn((
            Name::new("Floor_1"),
            Mesh3d(mesh_h.clone()),
            MeshMaterial3d(base_mat.clone()),
        ));
        scene_world.spawn((
            Name::new("Floor_2"),
            Mesh3d(mesh_h.clone()),
            MeshMaterial3d(base_mat.clone()),
        ));
        scene_world.spawn((
            Name::new("Floor_3"),
            Mesh3d(mesh_h),
            MeshMaterial3d(base_mat.clone()),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(scene_world));

        let mut node = TwinSceneNode {
            id: "city-root".to_owned(),
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "visible-mesh-names".to_owned(),
            TwinPropValue::StrList(vec!["Floor_1".to_owned(), "Floor_3".to_owned()]),
        );
        node.extra_props.insert(
            "visible-mesh-values".to_owned(),
            TwinPropValue::FloatList(vec![0.0, 0.0]),
        );
        node.extra_props.insert(
            "color-mesh-names".to_owned(),
            TwinPropValue::StrList(vec!["Floor_2".to_owned(), "Floor_3".to_owned()]),
        );
        node.extra_props.insert(
            "color-mesh-values".to_owned(),
            TwinPropValue::StrList(vec!["#ff0000".to_owned(), "#00ff00".to_owned()]),
        );

        let mut sub_mesh_overrides = bevy::platform::collections::HashMap::new();
        super::apply_by_name_list_overrides(&node, true, true, &mut sub_mesh_overrides);
        assert_eq!(sub_mesh_overrides.len(), 3);

        app.world_mut().spawn((
            WorldAssetRoot(world_asset_h),
            Transform::IDENTITY,
            GlobalTransform::default(),
            PendingGltfModel {
                slot: 0,
                node_id: "city-root".to_owned(),
                model_url: "/kits/assets/city.glb".to_owned(),
                handle: None,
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
                fallback_material: base_mat,
                sub_mesh_overrides,
            },
        ));

        app.update();
        app.update();

        let mut hidden_names: Vec<String> = Vec::new();
        let mut floor2_red: Option<f32> = None;
        for (name, vis, mat3d) in app
            .world_mut()
            .query::<(
                &Name,
                Option<&Visibility>,
                &MeshMaterial3d<StandardMaterial>,
            )>()
            .iter(app.world())
        {
            if vis == Some(&Visibility::Hidden) {
                hidden_names.push(name.as_str().to_owned());
            }
            if name.as_str() == "Floor_2"
                && let Some(mat) = app
                    .world()
                    .resource::<Assets<StandardMaterial>>()
                    .get(&mat3d.0)
            {
                floor2_red = Some(mat.base_color.to_srgba().red);
            }
        }
        hidden_names.sort();
        assert_eq!(
            hidden_names,
            vec!["Floor_1".to_owned(), "Floor_3".to_owned()]
        );
        assert!(floor2_red.is_some_and(|r| r > 0.95));
    }

    #[test]
    fn preheat_warmup_alpha_index_billboard_and_night_only_runtime_parity() {
        use crate::{
            materials::AlphaIndexSortOrder,
            models::primitives::{resolve_billboard_mode, resolve_node_alpha_index},
            scene3d::is_node_night_hidden,
        };
        use bevy::camera::visibility::NoFrustumCulling;
        use digitaltwin_scene::{TwinFaceCameraMode, TwinPropValue, TwinSceneNode};

        // 1. Verify `billboard-mode`, `alpha-index`, and `only-show-night` prop parsing.
        let mut prop_node = TwinSceneNode {
            id: "prop-node".to_owned(),
            ..TwinSceneNode::default()
        };
        prop_node.extra_props.insert(
            "billboard-mode".to_owned(),
            TwinPropValue::Str("7".to_owned()),
        );
        prop_node
            .extra_props
            .insert("alpha-index".to_owned(), TwinPropValue::Int(12));
        prop_node
            .extra_props
            .insert("only-show-night".to_owned(), TwinPropValue::Bool(true));

        assert_eq!(
            resolve_billboard_mode(&prop_node, TwinFaceCameraMode::None),
            TwinFaceCameraMode::Always
        );
        assert_eq!(resolve_node_alpha_index(&prop_node, 0), 12);
        assert!(is_node_night_hidden(&prop_node, false));
        assert!(!is_node_night_hidden(&prop_node, true));

        // 2. Verify `GltfPreheatWarmup` keeps `NoFrustumCulling` for warmup frames, propagates
        // `AlphaIndexSortOrder`, and preserves submesh `always_render` after warmup finishes.
        let mut app = make_gltf_ready_test_app();
        app.add_systems(Update, super::tick_gltf_preheat_warmup);

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let mut scene_world = World::new();
        scene_world.spawn((
            Name::new("GlassCanopy"),
            Mesh3d(mesh_h.clone()),
            MeshMaterial3d(base_mat.clone()),
        ));
        scene_world.spawn((
            Name::new("PinnedBeacon"),
            Mesh3d(mesh_h),
            MeshMaterial3d(base_mat.clone()),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(scene_world));

        let mut sub_mesh_overrides = bevy::platform::collections::HashMap::new();
        sub_mesh_overrides.insert(
            "GlassCanopy".to_owned(),
            super::GltfSubMeshOverride {
                visible: true,
                cast_shadows: true,
                receive_shadows: true,
                opacity: 0.6,
                alpha_index: Some(25),
                ..Default::default()
            },
        );
        sub_mesh_overrides.insert(
            "PinnedBeacon".to_owned(),
            super::GltfSubMeshOverride {
                visible: true,
                cast_shadows: true,
                receive_shadows: true,
                opacity: 1.0,
                always_render: true,
                ..Default::default()
            },
        );

        let root = app
            .world_mut()
            .spawn((
                WorldAssetRoot(world_asset_h),
                Transform::IDENTITY,
                GlobalTransform::default(),
                NoFrustumCulling,
                AlphaIndexSortOrder(5),
                super::GltfPreheatWarmup {
                    remaining_frames: 2,
                    keep_always_render: false,
                },
                PendingGltfModel {
                    slot: 0,
                    node_id: "warmup-root".to_owned(),
                    model_url: "/kits/assets/warmup.glb".to_owned(),
                    handle: None,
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
                    fallback_material: base_mat,
                    sub_mesh_overrides,
                },
            ))
            .id();

        // Frame 1 & 2: warmup active -> root and descendants carry `NoFrustumCulling`.
        app.update();
        app.update();
        assert!(app.world().entity(root).contains::<NoFrustumCulling>());

        // Frame 3: warmup finishes -> root and `GlassCanopy` drop `NoFrustumCulling`,
        // while `PinnedBeacon` (`always_render: true`) retains `NoFrustumCulling`.
        app.update();
        assert!(
            !app.world()
                .entity(root)
                .contains::<super::GltfPreheatWarmup>()
        );
        assert!(!app.world().entity(root).contains::<NoFrustumCulling>());

        let mut canopy_alpha = None;
        let mut canopy_no_cull = None;
        let mut beacon_alpha = None;
        let mut beacon_no_cull = None;
        for (name, alpha, no_cull) in app
            .world_mut()
            .query::<(
                &Name,
                Option<&AlphaIndexSortOrder>,
                Option<&NoFrustumCulling>,
            )>()
            .iter(app.world())
        {
            match name.as_str() {
                "GlassCanopy" => {
                    canopy_alpha = alpha.map(|a| a.0);
                    canopy_no_cull = Some(no_cull.is_some());
                }
                "PinnedBeacon" => {
                    beacon_alpha = alpha.map(|a| a.0);
                    beacon_no_cull = Some(no_cull.is_some());
                }
                _ => {}
            }
        }
        assert_eq!(canopy_alpha, Some(25));
        assert_eq!(canopy_no_cull, Some(false));
        assert_eq!(beacon_alpha, Some(5));
        assert_eq!(beacon_no_cull, Some(true));
    }

    #[test]
    fn library_manager_inheritance_and_inline_submesh_overrides_work() {
        let mut mgr = TwinSceneNode {
            id: "mgr-rock".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        mgr.extra_props
            .insert("ssr-enabled".to_owned(), TwinPropValue::Bool(true));
        mgr.extra_props
            .insert("ssr-depth".to_owned(), TwinPropValue::Float(18.5));
        mgr.extra_props
            .insert("receive-ao-area".to_owned(), TwinPropValue::Bool(false));

        let piece = TwinSceneNode {
            id: "piece-rock-1".to_owned(),
            parent_id: Some("mgr-rock".to_owned()),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };

        let inline_grp = TwinSceneNode {
            id: "inline-grp-1".to_owned(),
            parent_id: Some("piece-rock-1".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };

        let mut inline_rock = TwinSceneNode {
            id: "inline-rock-1".to_owned(),
            parent_id: Some("inline-grp-1".to_owned()),
            name: "岩石1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        inline_rock.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        inline_rock
            .extra_props
            .insert("use-vertex-color".to_owned(), TwinPropValue::Bool(true));
        inline_rock.extra_props.insert(
            "vertex-color".to_owned(),
            TwinPropValue::Str("#ffffff".to_owned()),
        );

        let doc = TwinSceneDocument {
            nodes: vec![
                mgr.clone(),
                piece.clone(),
                inline_grp.clone(),
                inline_rock.clone(),
            ],
            ..TwinSceneDocument::default()
        };

        assert!(super::inherited_prop_bool(
            &doc,
            &piece,
            &["ssr-enabled"],
            false
        ));
        assert!(
            (super::inherited_prop_f32(&doc, &piece, &["ssr-depth"], 10.0) - 18.5).abs() < 1e-4
        );
        assert!(!super::inherited_prop_bool(
            &doc,
            &piece,
            &["receive-ao-area"],
            true
        ));
        assert!(super::is_descendant_of_node(&doc, &inline_rock, &piece.id));
        assert!(super::is_inline_sub_override_visible(
            &doc,
            &inline_rock,
            &piece.id,
            false
        ));
        assert!(super::is_neutral_white_color(Color::WHITE));
        assert!(!super::is_neutral_white_color(Color::srgb(0.2, 0.7, 0.4)));
    }

    #[test]
    fn spawn_gltf_model_inherits_parent_ao_and_own_decal_flags() {
        use bevy::platform::collections::HashMap;

        use bevy::{camera::visibility::RenderLayers, ecs::system::RunSystemOnce};
        use digitaltwin_scene::TwinNodePayload;

        let mut mgr = TwinSceneNode {
            id: "mgr-rock".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        mgr.extra_props
            .insert("receive-ao-area".to_owned(), TwinPropValue::Bool(false));

        let mut piece = TwinSceneNode {
            id: "piece-rock-1".to_owned(),
            parent_id: Some("mgr-rock".to_owned()),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/environment/rock-1.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        piece
            .extra_props
            .insert("receive-decal".to_owned(), TwinPropValue::Bool(false));

        let doc = TwinSceneDocument {
            nodes: vec![mgr, piece.clone()],
            ..TwinSceneDocument::default()
        };

        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());

        let spawned = world
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>| {
                    let mat_map = HashMap::new();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &piece,
                        twin_doc: &doc,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &piece.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned gltf root")
                },
            )
            .expect("system run");

        let up = world
            .entity(spawned)
            .get::<super::PendingPbrExtUpgrade>()
            .expect("PendingPbrExtUpgrade");
        assert_eq!(up.extension.uniforms.params1.z, 0.0);
        assert_eq!(up.extension.uniforms.decal_meta.x, 0.0);
    }

    #[test]
    fn inline_subnode_show_at_night_hides_in_day_and_shows_at_night() {
        let mgr = TwinSceneNode {
            id: "mgr-lamp".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        let piece = TwinSceneNode {
            id: "piece-lamp".to_owned(),
            parent_id: Some("mgr-lamp".to_owned()),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };
        let mut night_head = TwinSceneNode {
            id: "inline-lamp-head".to_owned(),
            parent_id: Some("piece-lamp".to_owned()),
            name: "路灯-光源".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        night_head.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        night_head
            .extra_props
            .insert("show-at-night".to_owned(), TwinPropValue::Bool(true));

        let doc = TwinSceneDocument {
            nodes: vec![mgr, piece.clone(), night_head.clone()],
            ..TwinSceneDocument::default()
        };
        assert!(!super::is_inline_sub_override_visible(
            &doc,
            &night_head,
            &piece.id,
            false
        ));
        assert!(super::is_inline_sub_override_visible(
            &doc,
            &night_head,
            &piece.id,
            true
        ));
    }

    #[test]
    fn poll_pending_gltf_models_records_diagnostic_on_failed_hub_asset() {
        use super::poll_pending_gltf_models;
        use crate::{
            asset_hub::BinaryAssetHub,
            fx::{FxDiagnosticCode, FxDiagnostics},
            models::mesh_formats::ModelsMeshCache,
        };
        use bevy::gltf::{Gltf, GltfMesh};
        use bevy::platform::collections::HashMap;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<ModelsMeshCache>();
        app.init_resource::<FxDiagnostics>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<Gltf>();
        app.init_asset::<GltfMesh>();
        app.add_systems(Update, poll_pending_gltf_models);

        let bad_unknown_url = "/kits/modellib/glb/equipment/broken.invalid";
        let bad_obj_url = "/api/project-assets/bad-obj/model/obj";
        let mut pending = HashMap::new();
        pending.insert(
            bad_unknown_url.to_owned(),
            (
                "application/x-unknown".to_owned(),
                b"not-a-valid-glb".to_vec(),
            ),
        );
        pending.insert(bad_obj_url.to_owned(), ("model/obj".to_owned(), Vec::new()));
        let mut imgs = Assets::<Image>::default();
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut imgs);

        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let make_pending = |node_id: &str, url: &str| PendingGltfModel {
            slot: 0,
            node_id: node_id.to_owned(),
            model_url: url.to_owned(),
            handle: None,
            instantiated: false,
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
            fallback_material: mat_h.clone(),
            sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
        };
        let unknown_root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                make_pending("broken-unknown-node", bad_unknown_url),
            ))
            .id();
        let bad_obj_root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                make_pending("broken-obj-node", bad_obj_url),
            ))
            .id();

        app.update();

        for (entity, node_id, url) in [
            (unknown_root, "broken-unknown-node", bad_unknown_url),
            (bad_obj_root, "broken-obj-node", bad_obj_url),
        ] {
            let state = app
                .world()
                .entity(entity)
                .get::<PendingGltfModel>()
                .expect("PendingGltfModel remains attached");
            assert!(state.failed, "expected {node_id} to fail");
            let diags = app.world().resource::<FxDiagnostics>();
            assert!(diags.entries.iter().any(|entry| {
                entry.node_id == node_id
                    && entry.code == FxDiagnosticCode::GltfLoadFailed
                    && entry.message.contains(url)
            }));
        }
    }

    #[test]
    fn enclosure_wall_subdivides_segments_and_applies_wall_size_scale() {
        let mut wall = TwinSceneNode {
            id: "rail-wall-1".to_owned(),
            name: "围墙".to_owned(),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        wall.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("enclosure-wall".to_owned()),
        );
        wall.extra_props.insert(
            "wall-size".to_owned(),
            TwinPropValue::FloatList(vec![4.59, 0.693]),
        );
        wall.extra_props
            .insert("base-size".to_owned(), TwinPropValue::Vec3([1.5, 0.7, 5.0]));
        wall.extra_props
            .insert("offset".to_owned(), TwinPropValue::Vec3([1.0, 0.0, 2.0]));
        wall.extra_props
            .insert("closed".to_owned(), TwinPropValue::Bool(true));

        let mut doc = TwinSceneDocument {
            nodes: vec![wall.clone()],
            ..TwinSceneDocument::default()
        };
        let empty = super::compute_enclosure_wall_tiles(&doc, &wall)
            .expect("enclosure-wall returns Some(Vec)");
        assert!(empty.is_empty(), "fewer than 2 points should yield 0 tiles");

        wall.extra_props.insert(
            "points".to_owned(),
            TwinPropValue::FloatList(vec![0.0, 0.0, 0.0, 0.0, 0.0, 10.0, 10.0, 0.0, 10.0]),
        );
        doc.nodes = vec![wall.clone()];
        let tiles = super::compute_enclosure_wall_tiles(&doc, &wall).expect("tiles computed");
        // Seg 1 (10m) -> 2 tiles; Seg 2 (10m) -> 2 tiles; Closing seg (14.14m -> round 3) -> 3 tiles.
        assert_eq!(tiles.len(), 7);

        let expected_sx = 4.59_f32 / 1.5;
        let expected_sy = 0.693_f32 / 0.7;
        assert!((tiles[0].scale.x - expected_sx).abs() < 1e-4);
        assert!((tiles[0].scale.y - expected_sy).abs() < 1e-4);
        assert!((tiles[0].scale.z - 1.0).abs() < 1e-4);
        // First tile midpoint on segment (1,0,2) -> (1,0,12) at t=0.25 => (1, 0, 4.5), +Z forward.
        assert!((tiles[0].translation - Vec3::new(1.0, 0.0, 4.5)).length() < 1e-4);
        let forward0 = tiles[0].rotation * Vec3::Z;
        assert!((forward0 - Vec3::Z).length() < 1e-4);
        // Segment 2 heading +X: (1,0,12) -> (11,0,12)
        let forward2 = tiles[2].rotation * Vec3::Z;
        assert!((forward2 - Vec3::X).length() < 1e-4);
    }

    #[test]
    fn enclosure_wall_spawns_tiled_world_asset_roots_and_propagates_ready() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<bevy::gltf::Gltf>();
        app.init_asset::<bevy::gltf::GltfMesh>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.init_resource::<ModelsMeshCache>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<FxDiagnostics>();
        app.add_systems(Update, super::poll_pending_gltf_models);
        app.add_systems(
            PostUpdate,
            sync_gltf_world_bounds.after(TransformSystems::Propagate),
        );
        app.add_observer(on_gltf_world_instance_ready);

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(1.5, 0.7, 5.0));
        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mut sub_world = World::new();
        sub_world.spawn((
            Mesh3d(mesh_h),
            MeshMaterial3d(mat_h.clone()),
            GltfMeshName("铁轨_primitive0".to_owned()),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        let gltf_handle = {
            let mut gltfs = app.world_mut().resource_mut::<Assets<bevy::gltf::Gltf>>();
            gltfs.add(bevy::gltf::Gltf {
                default_scene: Some(world_asset_h.clone()),
                scenes: vec![world_asset_h],
                named_scenes: Default::default(),
                meshes: Vec::new(),
                named_meshes: Default::default(),
                materials: Vec::new(),
                named_materials: Default::default(),
                nodes: Vec::new(),
                named_nodes: Default::default(),
                skins: Vec::new(),
                named_skins: Default::default(),
                animations: Vec::new(),
                named_animations: Default::default(),
                source: None,
            })
        };

        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 2,
                    node_id: "wall-1".to_owned(),
                    model_url: "/kits/modellib/glb/traffic/rail-track.glb".to_owned(),
                    handle: Some(gltf_handle),
                    instantiated: false,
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
                    fallback_material: mat_h,
                    sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
                },
                super::EnclosureWallTiles(vec![
                    Transform::from_translation(Vec3::new(0.0, 0.0, 2.5)),
                    Transform::from_translation(Vec3::new(0.0, 0.0, 7.5)),
                ]),
            ))
            .id();

        app.update();
        app.update();
        app.update();
        app.update();

        let children: Vec<Entity> = app
            .world()
            .entity(root)
            .get::<Children>()
            .map(|c| c.iter().collect())
            .unwrap_or_default();
        assert_eq!(
            children.len(),
            2,
            "expected 2 tiled WorldAssetRoot children"
        );
        for child in &children {
            assert!(app.world().entity(*child).get::<WorldAssetRoot>().is_some());
        }

        let mut clip_leaf_count = 0usize;
        for tile_ent in &children {
            if let Some(tile_kids) = app.world().entity(*tile_ent).get::<Children>() {
                for desc in tile_kids.iter() {
                    if app.world().entity(desc).get::<ClipLeafTarget>().is_some() {
                        clip_leaf_count += 1;
                        assert_eq!(
                            app.world().entity(desc).get::<RenderLayers>(),
                            Some(&RenderLayers::layer(2))
                        );
                    }
                }
            }
        }
        assert_eq!(
            clip_leaf_count, 2,
            "each tiled WorldAssetRoot instance must propagate ClipLeafTarget + RenderLayers"
        );
        let bounds = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(2, "wall-1")
            .and_then(|r| r.world_bounds.as_ref())
            .expect("NeedsBoundsSync updates union bounds across tiles");
        assert!(
            bounds.size[2] > 9.0,
            "union Z extent should span both tiles (>9m), got {:?}",
            bounds.size
        );
    }

    #[test]
    fn poll_pending_gltf_models_ignores_same_frame_despawned_entity() {
        use crate::models::mesh_formats::ModelsMeshCache;
        use bevy::gltf::GltfMesh;
        use bevy::world_serialization::{WorldAsset, WorldSerializationPlugin};

        fn despawn_pending_in_same_tick(
            mut commands: Commands,
            q: Query<Entity, With<PendingGltfModel>>,
        ) {
            for entity in &q {
                commands.entity(entity).try_despawn();
            }
        }

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            WorldSerializationPlugin,
        ));
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<bevy::gltf::Gltf>();
        app.init_asset::<GltfMesh>();
        app.init_resource::<ModelsMeshCache>();
        app.add_systems(
            Update,
            despawn_pending_in_same_tick.before(super::poll_pending_gltf_models),
        );
        app.add_systems(Update, super::poll_pending_gltf_models);

        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(World::new()));
        let gltf_handle = app
            .world_mut()
            .resource_mut::<Assets<bevy::gltf::Gltf>>()
            .add(bevy::gltf::Gltf {
                default_scene: Some(world_asset_h.clone()),
                scenes: vec![world_asset_h],
                named_scenes: Default::default(),
                meshes: Vec::new(),
                named_meshes: Default::default(),
                materials: Vec::new(),
                named_materials: Default::default(),
                nodes: Vec::new(),
                named_nodes: Default::default(),
                skins: Vec::new(),
                named_skins: Default::default(),
                animations: Vec::new(),
                named_animations: Default::default(),
                source: None,
            });

        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 0,
                    node_id: "raced-gltf".to_owned(),
                    model_url: "/kits/modellib/glb/equipment/base-station.glb".to_owned(),
                    handle: Some(gltf_handle),
                    instantiated: false,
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
                    fallback_material: mat_h,
                    sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
                },
            ))
            .id();

        app.update();
        assert!(app.world().get_entity(root).is_err());
    }

    #[test]
    fn multi_material_inline_primitives_preserve_translucent_and_emissive_without_wildcard_clobber()
    {
        use bevy::platform::collections::HashMap;

        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinNodePayload, TwinPbrMaterialConfig,
            TwinTransparencyMode,
        };

        let mat_steel = TwinMaterialDef {
            id: "mat-steel".to_owned(),
            name: "steel".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#c2c9d1".to_owned(),
                metallic: 0.8,
                roughness: 0.28,
                alpha: 1.0,
                transparency_mode: TwinTransparencyMode::Opaque,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mat_glass = TwinMaterialDef {
            id: "mat-glass".to_owned(),
            name: "window_glass".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#94bddb".to_owned(),
                metallic: 0.1,
                roughness: 0.08,
                alpha: 0.32,
                transparency_mode: TwinTransparencyMode::AlphaBlend,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mat_beacon = TwinMaterialDef {
            id: "mat-beacon".to_owned(),
            name: "amber_beacon".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#f58f0f".to_owned(),
                metallic: 0.0,
                roughness: 0.5,
                emissive_color: "#f5850d".to_owned(),
                emissive_intensity: 1.5,
                alpha: 1.0,
                transparency_mode: TwinTransparencyMode::Opaque,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };

        let piece = TwinSceneNode {
            id: "piece-eq2".to_owned(),
            name: "设备21".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/industrial-kit/equipment-2.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        let mut inline_grp = TwinSceneNode {
            id: "inline-grp".to_owned(),
            parent_id: Some("piece-eq2".to_owned()),
            name: "内联节点".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        inline_grp.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("piece-group".to_owned()),
        );
        let mut wrapper = TwinSceneNode {
            id: "wrap-root".to_owned(),
            parent_id: Some("inline-grp".to_owned()),
            name: "设备2".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        wrapper.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        let mut housing = TwinSceneNode {
            id: "housing".to_owned(),
            parent_id: Some("wrap-root".to_owned()),
            name: "housing".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        housing.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        let mut housing_p0 = TwinSceneNode {
            id: "housing-p0".to_owned(),
            parent_id: Some("housing".to_owned()),
            name: "housing_primitive0".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-steel".to_owned()),
            ..TwinSceneNode::default()
        };
        housing_p0.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-primitive-leaf".to_owned()),
        );
        housing_p0
            .extra_props
            .insert("primitiveIndex".to_owned(), TwinPropValue::Int(0));
        let mut housing_p1 = TwinSceneNode {
            id: "housing-p1".to_owned(),
            parent_id: Some("housing".to_owned()),
            name: "housing_primitive1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-glass".to_owned()),
            ..TwinSceneNode::default()
        };
        housing_p1.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-primitive-leaf".to_owned()),
        );
        housing_p1
            .extra_props
            .insert("primitiveIndex".to_owned(), TwinPropValue::Int(1));
        let mut beacon = TwinSceneNode {
            id: "beacon".to_owned(),
            parent_id: Some("wrap-root".to_owned()),
            name: "beacon".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-beacon".to_owned()),
            ..TwinSceneNode::default()
        };
        beacon.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );

        let doc = TwinSceneDocument {
            nodes: vec![
                piece.clone(),
                inline_grp,
                wrapper,
                housing,
                housing_p0,
                housing_p1,
                beacon,
            ],
            materials: vec![mat_steel.clone(), mat_glass.clone(), mat_beacon.clone()],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Name>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);

        let piece_clone = piece.clone();
        let doc_clone = doc.clone();
        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &piece_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &piece_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned gltf root")
                },
            )
            .expect("spawn system");

        let pending = app
            .world()
            .entity(root_ent)
            .get::<PendingGltfModel>()
            .expect("PendingGltfModel");
        assert!(
            !pending.sub_mesh_overrides.contains_key("*"),
            "multi-mesh library model must never emit wildcard '*' material override"
        );

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let orig_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        let housing_ent = sub_world
            .spawn((
                Name::new("housing"),
                Transform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();
        sub_world.spawn((
            Name::new("Mesh.0"),
            GltfMeshName("housing".to_owned()),
            Mesh3d(dummy_mesh.clone()),
            MeshMaterial3d(orig_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ChildOf(housing_ent),
        ));
        sub_world.spawn((
            Name::new("Mesh.1"),
            GltfMeshName("housing".to_owned()),
            Mesh3d(dummy_mesh.clone()),
            MeshMaterial3d(orig_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ChildOf(housing_ent),
        ));
        let beacon_parent = sub_world
            .spawn((
                Name::new("beacon"),
                Transform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();
        sub_world.spawn((
            Name::new("Mesh.2"),
            GltfMeshName("beacon".to_owned()),
            Mesh3d(dummy_mesh),
            MeshMaterial3d(orig_mat),
            Transform::IDENTITY,
            Visibility::Inherited,
            ChildOf(beacon_parent),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));

        app.update();
        app.update();
        app.update();

        let mut found_mats: HashMap<String, Handle<StandardMaterial>> = HashMap::new();
        {
            let world = app.world_mut();
            let mut q = world.query::<(&Name, &MeshMaterial3d<StandardMaterial>)>();
            for (name, mat_h) in q.iter(world) {
                found_mats.insert(name.as_str().to_owned(), mat_h.0.clone());
            }
        }
        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let m0 = mats
            .get(found_mats.get("Mesh.0").expect("Mesh.0 spawned"))
            .expect("steel mat asset");
        let m1 = mats
            .get(found_mats.get("Mesh.1").expect("Mesh.1 spawned"))
            .expect("glass mat asset");
        let m2 = mats
            .get(found_mats.get("Mesh.2").expect("Mesh.2 spawned"))
            .expect("beacon mat asset");

        assert_eq!(m0.alpha_mode, AlphaMode::Opaque);
        assert!(m0.metallic > 0.7);
        assert_eq!(m1.alpha_mode, AlphaMode::Blend);
        assert!((m1.base_color.alpha() - 0.32).abs() < 0.02);
        assert_eq!(m2.alpha_mode, AlphaMode::Opaque);
        assert!(
            m2.emissive.red > 1.0,
            "emissive beacon must preserve HDR linear emission (got {:?})",
            m2.emissive
        );
    }

    #[test]
    fn unnamed_material_and_duplicate_parent_names_resolve_per_entity_primitives() {
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinNodePayload, TwinPbrMaterialConfig,
            TwinTransparencyMode,
        };

        let mat_steel = TwinMaterialDef {
            id: "mat-steel".to_owned(),
            name: "steel".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#707885".to_owned(),
                metallic: 0.85,
                roughness: 0.25,
                alpha: 1.0,
                transparency_mode: TwinTransparencyMode::Opaque,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mat_glass = TwinMaterialDef {
            id: "mat-glass".to_owned(),
            name: "glass".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#94bddb".to_owned(),
                metallic: 0.1,
                roughness: 0.08,
                alpha: 0.35,
                transparency_mode: TwinTransparencyMode::AlphaBlend,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let piece = TwinSceneNode {
            id: "piece-dup".to_owned(),
            name: "测试机1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/industrial-kit/equipment-2.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        let mut housing = TwinSceneNode {
            id: "housing".to_owned(),
            parent_id: Some("piece-dup".to_owned()),
            name: "housing".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        housing.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        let mut p0 = TwinSceneNode {
            id: "housing-p0".to_owned(),
            parent_id: Some("housing".to_owned()),
            name: "housing_primitive0".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-steel".to_owned()),
            ..TwinSceneNode::default()
        };
        p0.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-primitive-leaf".to_owned()),
        );
        let mut p1 = TwinSceneNode {
            id: "housing-p1".to_owned(),
            parent_id: Some("housing".to_owned()),
            name: "housing_primitive1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-glass".to_owned()),
            ..TwinSceneNode::default()
        };
        p1.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-primitive-leaf".to_owned()),
        );
        let doc = TwinSceneDocument {
            nodes: vec![piece.clone(), housing, p0, p1],
            materials: vec![mat_steel, mat_glass],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Name>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);

        let piece_clone = piece.clone();
        let doc_clone = doc.clone();
        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &piece_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &piece_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned gltf root")
                },
            )
            .expect("spawn system");

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let orig_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        // Simulate two sibling nodes both named "housing" whose primitive entities also have
        // `Name("housing")` (bevy_gltf behavior when glTF material has no name).
        let mut sub_world = World::new();
        for _ in 0..2 {
            let parent = sub_world
                .spawn((
                    Name::new("housing"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                ))
                .id();
            for _ in 0..2 {
                sub_world.spawn((
                    Name::new("housing"),
                    GltfMeshName("housing".to_owned()),
                    Mesh3d(dummy_mesh.clone()),
                    MeshMaterial3d(orig_mat.clone()),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(parent),
                ));
            }
        }
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));

        app.update();
        app.update();
        app.update();

        let mut steel_count = 0usize;
        let mut glass_count = 0usize;
        let world = app.world_mut();
        let mat_handles: Vec<Handle<StandardMaterial>> = world
            .query::<&MeshMaterial3d<StandardMaterial>>()
            .iter(world)
            .map(|h| h.0.clone())
            .collect();
        let mats = app.world().resource::<Assets<StandardMaterial>>();
        for h in mat_handles {
            let mat = mats.get(&h).expect("material exists");
            if mat.alpha_mode == AlphaMode::Blend && (mat.base_color.alpha() - 0.35).abs() < 0.02 {
                glass_count += 1;
            } else if mat.alpha_mode == AlphaMode::Opaque && mat.metallic > 0.7 {
                steel_count += 1;
            }
        }
        assert_eq!(
            steel_count, 2,
            "both duplicate parents must resolve primitive0 to steel"
        );
        assert_eq!(
            glass_count, 2,
            "both duplicate parents must resolve primitive1 to glass"
        );
    }

    #[test]
    fn single_leaf_multi_material_rock_binds_distinct_pbr_materials_per_primitive() {
        use bevy::ecs::system::RunSystemOnce;
        use bevy::world_serialization::{WorldAsset, WorldSerializationPlugin};
        use digitaltwin_scene::{
            TwinMaterialDef, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            twin_v2::TwinMaterialKind,
        };

        let mut mat_mid = TwinMaterialDef {
            id: "mat-rock-mid".to_owned(),
            name: "brown_rock".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#544036".to_owned(),
                metallic: 0.0,
                roughness: 0.92,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        mat_mid
            .extra_props
            .insert("gltfMaterialIndex".to_owned(), TwinPropValue::Int(0));

        let mut mat_shear = TwinMaterialDef {
            id: "mat-rock-shear".to_owned(),
            name: "pale_shear".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#b3a394".to_owned(),
                metallic: 0.0,
                roughness: 0.84,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        mat_shear
            .extra_props
            .insert("gltfMaterialIndex".to_owned(), TwinPropValue::Int(1));

        let mut piece = TwinSceneNode {
            id: "rock-piece-5".to_owned(),
            name: "岩石51".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/environment/rock-5.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        piece.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("model-piece-v2".to_owned()),
        );

        let mut inline_rock = TwinSceneNode {
            id: "rock-leaf-5".to_owned(),
            parent_id: Some("rock-piece-5".to_owned()),
            name: "岩石5".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-rock-mid".to_owned()),
            ..TwinSceneNode::default()
        };
        inline_rock.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        inline_rock.extra_props.insert(
            "boundMaterialIds".to_owned(),
            TwinPropValue::StrList(vec!["mat-rock-mid".to_owned(), "mat-rock-shear".to_owned()]),
        );

        let doc = TwinSceneDocument {
            nodes: vec![piece.clone(), inline_rock],
            materials: vec![mat_mid, mat_shear],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Name>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);

        let piece_clone = piece.clone();
        let doc_clone = doc.clone();
        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &piece_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &piece_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned rock root")
                },
            )
            .expect("spawn rock");

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let orig_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        let parent = sub_world
            .spawn((
                Name::new("岩石5"),
                Transform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();
        for _ in 0..2 {
            sub_world.spawn((
                Name::new("岩石5"),
                GltfMeshName("岩石5".to_owned()),
                Mesh3d(dummy_mesh.clone()),
                MeshMaterial3d(orig_mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(parent),
            ));
        }
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));

        app.update();
        app.update();
        app.update();

        let world = app.world_mut();
        let mat_handles: Vec<Handle<StandardMaterial>> = world
            .query::<&MeshMaterial3d<StandardMaterial>>()
            .iter(world)
            .map(|h| h.0.clone())
            .collect();
        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let mut dark_brown = 0usize;
        let mut pale_tan = 0usize;
        for h in mat_handles {
            let mat = mats.get(&h).expect("material exists");
            let s = mat.base_color.to_srgba();
            if s.red < 0.45 && (mat.perceptual_roughness - 0.92).abs() < 0.02 {
                dark_brown += 1;
            } else if s.red > 0.60 && (mat.perceptual_roughness - 0.84).abs() < 0.02 {
                pale_tan += 1;
            }
        }
        assert_eq!(dark_brown, 1, "primitive 0 must resolve to brown_rock");
        assert_eq!(pale_tan, 1, "primitive 1 must resolve to pale_shear");
    }

    #[test]
    fn root_pbr_override_preserves_embedded_gltf_textures_without_double_opacity() {
        let mut app = make_gltf_ready_test_app();
        app.init_asset::<Image>();
        let tex_handle = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(Image::default());
        let embedded_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::WHITE,
                base_color_texture: Some(tex_handle.clone()),
                ..default()
            });
        let override_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgba(0.9, 0.85, 0.8, 0.6),
                alpha_mode: AlphaMode::Blend,
                perceptual_roughness: 0.42,
                ..default()
            });
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let mut scene_world = World::new();
        scene_world.spawn((
            Name::new("TexturedHull"),
            Mesh3d(mesh_h),
            MeshMaterial3d(embedded_mat),
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(scene_world));

        app.world_mut().spawn((
            WorldAssetRoot(world_asset_h),
            Transform::default(),
            GlobalTransform::default(),
            PendingGltfModel {
                slot: 0,
                node_id: "gltf-textured-override".to_owned(),
                model_url: "/uploads/textured.glb".to_owned(),
                handle: None,
                instantiated: true,
                failed: false,
                show_sub_elements: true,
                visible_mesh_name: None,
                visible_mesh_value: true,
                color_mesh_name: None,
                color_mesh_value: None,
                cast_shadows: true,
                receive_shadows: true,
                opacity: 0.6,
                negative_det: false,
                cull_flipped: false,
                override_material: true,
                is_water_material: false,
                fallback_material: override_mat,
                sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
            },
        ));

        app.update();
        app.update();

        let mat_handles: Vec<Handle<StandardMaterial>> = app
            .world_mut()
            .query::<&MeshMaterial3d<StandardMaterial>>()
            .iter(app.world())
            .map(|m| m.0.clone())
            .collect();
        assert_eq!(mat_handles.len(), 1);
        let resolved = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handles[0])
            .expect("resolved material exists");
        assert_eq!(
            resolved.base_color_texture.as_ref().map(Handle::id),
            Some(tex_handle.id()),
            "root PBR override must preserve embedded glTF base_color_texture"
        );
        assert!(
            (resolved.base_color.to_srgba().alpha - 0.6).abs() < 1e-4,
            "root PBR override must not double-multiply alpha"
        );
    }

    #[test]
    fn unexpanded_root_bound_material_ids_route_per_mesh_pbr_overrides() {
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            TwinMaterialDef, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            twin_v2::TwinMaterialKind,
        };

        let mut app = make_gltf_ready_test_app();
        app.init_asset::<Image>();
        app.register_type::<GltfMeshName>();
        let water_tex = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(Image::default());

        let mut mat_concrete = TwinMaterialDef {
            id: "mat-concrete".to_owned(),
            name: "concrete_wall".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#cccccc".to_owned(),
                roughness: 0.85,
                metallic: 0.0,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        mat_concrete.extra_props.insert(
            "gltfMeshNames".to_owned(),
            TwinPropValue::StrList(vec!["concrete_basin".to_owned()]),
        );

        let mut mat_water = TwinMaterialDef {
            id: "mat-water".to_owned(),
            name: "water_blue".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#2299ee".to_owned(),
                roughness: 0.15,
                metallic: 0.0,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        mat_water.extra_props.insert(
            "gltfMeshNames".to_owned(),
            TwinPropValue::StrList(vec!["water_body".to_owned()]),
        );

        let mut root_node = TwinSceneNode {
            id: "direct-upload-basin".to_owned(),
            name: "aeration-basin".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            material_id: None,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/uploads/aeration-basin.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        root_node.extra_props.insert(
            "boundMaterialIds".to_owned(),
            TwinPropValue::StrList(vec!["mat-concrete".to_owned(), "mat-water".to_owned()]),
        );

        let twin_doc = TwinSceneDocument {
            materials: vec![mat_concrete, mat_water],
            nodes: vec![root_node.clone()],
            ..TwinSceneDocument::default()
        };
        let root_clone = root_node.clone();
        let doc_clone = twin_doc.clone();

        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut mats: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &root_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: crate::env::SlotSurfaceModifiers::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut mats,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &root_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned direct-upload root")
                },
            )
            .expect("spawn direct-upload basin");

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let orig_concrete = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let orig_water = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color_texture: Some(water_tex.clone()),
                ..default()
            });

        let mut sub_world = World::new();
        sub_world.spawn((
            Name::new("concrete_basin"),
            GltfMeshName("concrete_basin".to_owned()),
            Mesh3d(dummy_mesh.clone()),
            MeshMaterial3d(orig_concrete),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        sub_world.spawn((
            Name::new("water_body"),
            GltfMeshName("water_body".to_owned()),
            Mesh3d(dummy_mesh),
            MeshMaterial3d(orig_water),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));

        app.update();
        app.update();
        app.update();

        let entries: Vec<(String, Handle<StandardMaterial>)> = app
            .world_mut()
            .query::<(&Name, &MeshMaterial3d<StandardMaterial>)>()
            .iter(app.world())
            .map(|(n, m)| (n.as_str().to_owned(), m.0.clone()))
            .collect();
        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let concrete_mat = entries
            .iter()
            .find(|(n, _)| n == "concrete_basin")
            .and_then(|(_, h)| mats.get(h))
            .expect("concrete_basin material");
        let water_mat = entries
            .iter()
            .find(|(n, _)| n == "water_body")
            .and_then(|(_, h)| mats.get(h))
            .expect("water_body material");

        assert!(
            (concrete_mat.perceptual_roughness - 0.85).abs() < 0.02,
            "concrete_basin should get concrete_wall roughness 0.85"
        );
        assert!(
            (water_mat.perceptual_roughness - 0.15).abs() < 0.02,
            "water_body should get water_blue roughness 0.15"
        );
        assert_eq!(
            water_mat.base_color_texture.as_ref().map(Handle::id),
            Some(water_tex.id()),
            "water_body must inherit embedded glTF water texture"
        );
    }

    #[test]
    fn sub_mesh_pbr_ext_upgrade_overrides_root_upgrade_via_bound_materials() {
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            TwinMaterialDef, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            twin_v2::TwinMaterialKind,
        };

        let mut app = make_gltf_ready_test_app();
        app.init_asset::<Image>();
        app.register_type::<GltfMeshName>();

        let mut mat_tank = TwinMaterialDef {
            id: "mat-holo-tank".to_owned(),
            name: "holo_tank".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#24a8ff".to_owned(),
                roughness: 0.2,
                metallic: 0.1,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        mat_tank.extra_props.insert(
            "gltfMeshNames".to_owned(),
            TwinPropValue::StrList(vec!["front_cyl_1_mesh".to_owned()]),
        );
        mat_tank
            .extra_props
            .insert("holo-grid".to_owned(), TwinPropValue::Bool(true));
        mat_tank
            .extra_props
            .insert("liquid-level".to_owned(), TwinPropValue::Float(0.65));
        mat_tank
            .extra_props
            .insert("liquid-y-min".to_owned(), TwinPropValue::Float(0.2));
        mat_tank
            .extra_props
            .insert("liquid-y-max".to_owned(), TwinPropValue::Float(6.2));

        let mut mat_base = TwinMaterialDef {
            id: "mat-base-lm".to_owned(),
            name: "base_lm".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig::default()),
            ..TwinMaterialDef::default()
        };
        mat_base.extra_props.insert(
            "gltfMeshNames".to_owned(),
            TwinPropValue::StrList(vec!["front_cyl_0_mesh".to_owned()]),
        );
        mat_base.extra_props.insert(
            "lightmap-texture-level".to_owned(),
            TwinPropValue::Float(1.4),
        );

        let mut root_node = TwinSceneNode {
            id: "tank-farm-root".to_owned(),
            name: "tank-farm".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/smart-factory/tank_farm.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        root_node.extra_props.insert(
            "boundMaterialIds".to_owned(),
            TwinPropValue::StrList(vec!["mat-base-lm".to_owned(), "mat-holo-tank".to_owned()]),
        );

        let twin_doc = TwinSceneDocument {
            materials: vec![mat_base, mat_tank],
            nodes: vec![root_node.clone()],
            ..TwinSceneDocument::default()
        };
        let root_clone = root_node.clone();
        let doc_clone = twin_doc.clone();

        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut mats: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &root_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: crate::env::SlotSurfaceModifiers::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut mats,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &root_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned tank-farm root")
                },
            )
            .expect("spawn tank-farm");

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let plain_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let dummy_em_tex = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(Image::default());
        let baked_em_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                emissive: LinearRgba::rgb(2.1, 2.1, 2.1),
                emissive_texture: Some(dummy_em_tex.clone()),
                emissive_channel: bevy::mesh::UvChannel::Uv1,
                ..StandardMaterial::default()
            });

        let mut sub_world = World::new();
        sub_world.spawn((
            Name::new("front_cyl_0"),
            GltfMeshName("front_cyl_0_mesh".to_owned()),
            Mesh3d(dummy_mesh.clone()),
            MeshMaterial3d(plain_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        sub_world.spawn((
            Name::new("front_cyl_1"),
            GltfMeshName("front_cyl_1_mesh".to_owned()),
            Mesh3d(dummy_mesh.clone()),
            MeshMaterial3d(baked_em_mat),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        sub_world.spawn((
            Name::new("front_cyl_2"),
            GltfMeshName("front_cyl_2_mesh".to_owned()),
            Mesh3d(dummy_mesh),
            MeshMaterial3d(plain_mat),
            Transform::IDENTITY,
            Visibility::Inherited,
        ));
        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));

        app.update();
        app.update();
        app.update();

        let upgrades: Vec<(String, super::PendingPbrExtUpgrade)> = app
            .world_mut()
            .query::<(&Name, &super::PendingPbrExtUpgrade)>()
            .iter(app.world())
            .map(|(n, u)| (n.as_str().to_owned(), u.clone()))
            .collect();
        let plain_up = upgrades
            .iter()
            .find(|(n, _)| n == "front_cyl_0")
            .map(|(_, u)| u)
            .expect("non-overridden mesh should inherit root PendingPbrExtUpgrade");
        let tank_up = upgrades
            .iter()
            .find(|(n, _)| n == "front_cyl_1")
            .map(|(_, u)| u)
            .expect("bound mesh should receive sub-mesh PendingPbrExtUpgrade");

        assert!(
            (plain_up.extension.uniforms.decal_meta.w - 1.4).abs() < 1e-4,
            "plain mesh should inherit root lightmap-texture-level 1.4, got {}",
            plain_up.extension.uniforms.decal_meta.w
        );
        assert_eq!(plain_up.extension.uniforms.holo_liquid_params.x, 0.0);
        assert_eq!(tank_up.extension.uniforms.holo_liquid_params.x, 1.0);
        assert!(
            (tank_up.extension.uniforms.holo_liquid_params.y - 0.65).abs() < 1e-4,
            "bound sub-mesh must override root with liquid-level 0.65, got {}",
            tank_up.extension.uniforms.holo_liquid_params.y
        );
        let fallback_up = upgrades
            .iter()
            .find(|(n, _)| n == "front_cyl_2")
            .map(|(_, u)| u)
            .expect("unbound mesh should inherit default root PendingPbrExtUpgrade");
        assert!((fallback_up.extension.uniforms.decal_meta.w - 1.0).abs() < 1e-4);
        assert_eq!(fallback_up.extension.uniforms.holo_liquid_params.x, 0.0);

        let tank_mat_h = app
            .world_mut()
            .query::<(&Name, &MeshMaterial3d<StandardMaterial>)>()
            .iter(app.world())
            .find(|(n, _)| n.as_str() == "front_cyl_1")
            .map(|(_, m)| m.0.clone())
            .expect("front_cyl_1 should have merged StandardMaterial");
        let tank_mat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&tank_mat_h)
            .expect("tank material asset");
        assert_eq!(tank_mat.emissive_texture.as_ref(), Some(&dummy_em_tex));
        assert_eq!(tank_mat.emissive_channel, bevy::mesh::UvChannel::Uv1);
        assert!(
            (tank_mat.emissive.red - 2.1).abs() < 1e-4,
            "inherited emissive_texture must preserve orig.emissive instead of multiplying by black, got {:?}",
            tank_mat.emissive
        );
    }

    #[test]
    fn unexpanded_multi_level_ancestor_by_name_controls_cascade_single_and_multi_row_with_specificity()
     {
        let mut app = make_gltf_ready_test_app();
        app.init_asset::<bevy::mesh::skinning::SkinnedMeshInverseBindposes>();
        app.add_plugins(bevy::camera::visibility::VisibilityPlugin);
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<GltfMeshName>();

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::WHITE,
                ..default()
            });
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let build_deep_world = |mesh: Handle<Mesh>, mat: Handle<StandardMaterial>| {
            let mut sub_world = World::new();
            let bld_a = sub_world
                .spawn((
                    Name::new("Building_A"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                ))
                .id();
            let floor_1 = sub_world
                .spawn((
                    Name::new("Floor_1"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(bld_a),
                ))
                .id();
            let wall_node = sub_world
                .spawn((
                    Name::new("Wall_Node"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(floor_1),
                ))
                .id();
            sub_world.spawn((
                Name::new("Wall_Prim"),
                GltfMeshName("Wall_Mesh".to_owned()),
                Mesh3d(mesh.clone()),
                MeshMaterial3d(mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(wall_node),
            ));

            let floor_2 = sub_world
                .spawn((
                    Name::new("Floor_2"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(bld_a),
                ))
                .id();
            let wing_east = sub_world
                .spawn((
                    Name::new("Wing_East"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(floor_2),
                ))
                .id();
            let win_node = sub_world
                .spawn((
                    Name::new("Window_Node"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(wing_east),
                ))
                .id();
            sub_world.spawn((
                Name::new("Window_Prim"),
                GltfMeshName("Window_Mesh".to_owned()),
                Mesh3d(mesh.clone()),
                MeshMaterial3d(mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(win_node),
            ));

            let wing_west_node = sub_world
                .spawn((
                    Name::new("Wing_West_Node"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(floor_2),
                ))
                .id();
            sub_world.spawn((
                Name::new("Wing_West_Prim"),
                GltfMeshName("Wing_West_Mesh".to_owned()),
                Mesh3d(mesh.clone()),
                MeshMaterial3d(mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(wing_west_node),
            ));

            let bld_b = sub_world
                .spawn((
                    Name::new("Building_B"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                ))
                .id();
            let roof_node = sub_world
                .spawn((
                    Name::new("Roof_Node"),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(bld_b),
                ))
                .id();
            sub_world.spawn((
                Name::new("Roof_Prim"),
                GltfMeshName("Roof_Mesh".to_owned()),
                Mesh3d(mesh),
                MeshMaterial3d(mat),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(roof_node),
            ));
            sub_world
        };

        // Case 1: Single-row `visible_mesh_name` / `color_mesh_name` on top-level 4-deep ancestor groups.
        let world_asset_single =
            app.world_mut()
                .resource_mut::<Assets<WorldAsset>>()
                .add(WorldAsset::new(build_deep_world(
                    mesh_h.clone(),
                    base_mat.clone(),
                )));
        app.world_mut().spawn((
            WorldAssetRoot(world_asset_single),
            Transform::IDENTITY,
            GlobalTransform::default(),
            PendingGltfModel {
                slot: 0,
                node_id: "single-cascade-root".to_owned(),
                model_url: "/kits/assets/campus.glb".to_owned(),
                handle: None,
                instantiated: true,
                failed: false,
                show_sub_elements: true,
                visible_mesh_name: Some("Building_A".to_owned()),
                visible_mesh_value: false,
                color_mesh_name: Some("Building_B".to_owned()),
                color_mesh_value: Some(Color::srgb(0.0, 0.25, 1.0)),
                cast_shadows: true,
                receive_shadows: true,
                opacity: 1.0,
                negative_det: false,
                cull_flipped: false,
                override_material: false,
                is_water_material: false,
                fallback_material: base_mat.clone(),
                sub_mesh_overrides: bevy::platform::collections::HashMap::new(),
            },
        ));

        // Case 2: Multi-row `由名称控制` + legacy singular first-entry props + `!show_sub_elements`:
        // - `Building_A` -> hidden + red (`#ff0000`)
        // - `Floor_2` (child of `Building_A`) -> visible (`1.0`, overrides both `Building_A` hidden AND `!show_sub_elements`) + green (`#00ff00`)
        // - `Wing_East` (child of `Floor_2`) -> amber (`#ffaa00`) with NO visibility entry (must inherit `Floor_2` visible!)
        let mut multi_node = TwinSceneNode {
            id: "multi-cascade-root".to_owned(),
            ..TwinSceneNode::default()
        };
        multi_node.extra_props.insert(
            "visible-mesh-names".to_owned(),
            TwinPropValue::StrList(vec!["Building_A".to_owned(), "Floor_2".to_owned()]),
        );
        multi_node.extra_props.insert(
            "visible-mesh-values".to_owned(),
            TwinPropValue::FloatList(vec![0.0, 1.0]),
        );
        multi_node.extra_props.insert(
            "color-mesh-names".to_owned(),
            TwinPropValue::StrList(vec![
                "Building_A".to_owned(),
                "Floor_2".to_owned(),
                "Wing_East".to_owned(),
            ]),
        );
        multi_node.extra_props.insert(
            "color-mesh-values".to_owned(),
            TwinPropValue::StrList(vec![
                "#ff0000".to_owned(),
                "#00ff00".to_owned(),
                "#ffaa00".to_owned(),
            ]),
        );
        let mut multi_overrides = bevy::platform::collections::HashMap::new();
        super::apply_by_name_list_overrides(&multi_node, true, true, &mut multi_overrides);

        let world_asset_multi = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(build_deep_world(mesh_h, base_mat.clone())));
        let multi_root = app
            .world_mut()
            .spawn((
                WorldAssetRoot(world_asset_multi.clone()),
                Transform::IDENTITY,
                GlobalTransform::default(),
                Visibility::Inherited,
                PendingGltfModel {
                    slot: 1,
                    node_id: "multi-cascade-root".to_owned(),
                    model_url: "/kits/assets/campus.glb".to_owned(),
                    handle: None,
                    instantiated: true,
                    failed: false,
                    show_sub_elements: false,
                    // Simulate `twinModelAuthoring.ts` forwarding first row into singular keys too:
                    visible_mesh_name: Some("Building_A".to_owned()),
                    visible_mesh_value: false,
                    color_mesh_name: Some("Building_A".to_owned()),
                    color_mesh_value: Some(Color::srgb(1.0, 0.0, 0.0)),
                    cast_shadows: true,
                    receive_shadows: true,
                    opacity: 1.0,
                    negative_det: false,
                    cull_flipped: false,
                    override_material: false,
                    is_water_material: false,
                    fallback_material: base_mat.clone(),
                    sub_mesh_overrides: multi_overrides,
                },
            ))
            .id();

        // Case 3: Second `场景模型` instance sharing the EXACT same `world_asset_multi` handle with
        // conflicting ancestor `Building_A` (visible + cyan) / `Building_B` (hidden) AND Depth-0
        // `Roof_Node_primitive0` override beating singular `Roof_Mesh` mirror!
        let mut inst2_node = TwinSceneNode {
            id: "shared-inst-2".to_owned(),
            ..TwinSceneNode::default()
        };
        inst2_node.extra_props.insert(
            "visible-mesh-names".to_owned(),
            TwinPropValue::StrList(vec![
                "Building_A".to_owned(),
                "Building_B".to_owned(),
                "Roof_Node_primitive0".to_owned(),
            ]),
        );
        inst2_node.extra_props.insert(
            "visible-mesh-values".to_owned(),
            TwinPropValue::FloatList(vec![1.0, 0.0, 1.0]),
        );
        inst2_node.extra_props.insert(
            "color-mesh-names".to_owned(),
            TwinPropValue::StrList(vec![
                "Building_A".to_owned(),
                "Roof_Node_primitive0".to_owned(),
            ]),
        );
        inst2_node.extra_props.insert(
            "color-mesh-values".to_owned(),
            TwinPropValue::StrList(vec!["#00ffff".to_owned(), "#ff00ff".to_owned()]),
        );
        let mut inst2_overrides = bevy::platform::collections::HashMap::new();
        super::apply_by_name_list_overrides(&inst2_node, true, true, &mut inst2_overrides);
        app.world_mut().spawn((
            WorldAssetRoot(world_asset_multi),
            Transform::IDENTITY,
            GlobalTransform::default(),
            Visibility::Inherited,
            PendingGltfModel {
                slot: 2,
                node_id: "shared-inst-2".to_owned(),
                model_url: "/kits/assets/campus.glb".to_owned(),
                handle: None,
                instantiated: true,
                failed: false,
                show_sub_elements: true,
                visible_mesh_name: Some("Roof_Mesh".to_owned()),
                visible_mesh_value: false,
                color_mesh_name: Some("Roof_Mesh".to_owned()),
                color_mesh_value: Some(Color::srgb(0.2, 0.2, 0.2)),
                cast_shadows: true,
                receive_shadows: true,
                opacity: 1.0,
                negative_det: false,
                cull_flipped: false,
                override_material: false,
                is_water_material: false,
                fallback_material: base_mat,
                sub_mesh_overrides: inst2_overrides,
            },
        ));

        app.update();
        app.update();
        app.update();

        let mut single_results: bevy::platform::collections::HashMap<String, (Visibility, bool, [f32; 3])> =
            bevy::platform::collections::HashMap::new();
        let mut multi_results: bevy::platform::collections::HashMap<String, (Visibility, bool, [f32; 3])> =
            bevy::platform::collections::HashMap::new();
        let mut inst2_results: bevy::platform::collections::HashMap<String, (Visibility, bool, [f32; 3])> =
            bevy::platform::collections::HashMap::new();
        for (marker, name, vis, inh_vis, mat3d) in app
            .world_mut()
            .query::<(
                &TwinSceneEntity,
                &Name,
                &Visibility,
                &InheritedVisibility,
                &MeshMaterial3d<StandardMaterial>,
            )>()
            .iter(app.world())
        {
            let col = app
                .world()
                .resource::<Assets<StandardMaterial>>()
                .get(&mat3d.0)
                .expect("material")
                .base_color
                .to_srgba();
            let rgb = [col.red, col.green, col.blue];
            let rec = (*vis, inh_vis.get(), rgb);
            if marker.slot == 0 {
                single_results.insert(name.as_str().to_owned(), rec);
            } else if marker.slot == 1 {
                multi_results.insert(name.as_str().to_owned(), rec);
            } else if marker.slot == 2 {
                inst2_results.insert(name.as_str().to_owned(), rec);
            }
        }

        // Verify Case 1 (single-row 4-level cascade):
        assert_eq!(single_results["Wall_Prim"].0, Visibility::Hidden);
        assert_eq!(single_results["Window_Prim"].0, Visibility::Hidden);
        assert_eq!(single_results["Wing_West_Prim"].0, Visibility::Hidden);
        assert_ne!(single_results["Roof_Prim"].0, Visibility::Hidden);
        assert!(single_results["Roof_Prim"].2[2] > 0.95 && single_results["Roof_Prim"].2[0] < 0.05);

        // Verify Case 2 (multi-row specificity + partial property inheritance + `!show_sub_elements`):
        // `Wall_Prim` (under `Floor_1` -> `Building_A`) is hidden and tinted red (`Building_A`).
        assert_eq!(multi_results["Wall_Prim"].0, Visibility::Hidden);
        assert!(!multi_results["Wall_Prim"].1);
        assert!(multi_results["Wall_Prim"].2[0] > 0.95 && multi_results["Wall_Prim"].2[1] < 0.05);

        // `Wing_West_Prim` (under `Floor_2` -> `Building_A`) gets `Floor_2` visibility=Inherited (effective true) & green.
        assert_eq!(multi_results["Wing_West_Prim"].0, Visibility::Inherited);
        assert!(multi_results["Wing_West_Prim"].1);
        assert!(
            multi_results["Wing_West_Prim"].2[1] > 0.95
                && multi_results["Wing_West_Prim"].2[0] < 0.05
        );

        // `Window_Prim` (under `Wing_East` -> `Floor_2` -> `Building_A`) inherits `Floor_2` visibility
        // AND overrides color to `Wing_East` amber (`#ffaa00`).
        assert_eq!(multi_results["Window_Prim"].0, Visibility::Inherited);
        assert!(multi_results["Window_Prim"].1);
        assert!(
            multi_results["Window_Prim"].2[0] > 0.95
                && multi_results["Window_Prim"].2[1] > 0.55
                && multi_results["Window_Prim"].2[1] < 0.80
                && multi_results["Window_Prim"].2[2] < 0.05
        );

        // Verify Case 3 (shared WorldAsset isolation + Depth-0 primitive override > singular GltfMeshName):
        assert_eq!(inst2_results["Wall_Prim"].0, Visibility::Inherited);
        assert!(inst2_results["Wall_Prim"].1);
        assert!(inst2_results["Wall_Prim"].2[1] > 0.95 && inst2_results["Wall_Prim"].2[2] > 0.95);
        assert_eq!(inst2_results["Roof_Prim"].0, Visibility::Inherited);
        assert!(inst2_results["Roof_Prim"].1);
        assert!(inst2_results["Roof_Prim"].2[0] > 0.95 && inst2_results["Roof_Prim"].2[2] > 0.95);

        // Hiding the `场景模型` root entity (`multi_root`) MUST propagate `InheritedVisibility = false`
        // to `Wing_West_Prim` and `Window_Prim` (never leaking ghost meshes via `Visibility::Visible`!).
        app.world_mut()
            .entity_mut(multi_root)
            .insert(Visibility::Hidden);
        app.update();
        for (marker, name, inh_vis) in app
            .world_mut()
            .query::<(&TwinSceneEntity, &Name, &InheritedVisibility)>()
            .iter(app.world())
        {
            if marker.slot == 1 {
                assert!(
                    !inh_vis.get(),
                    "hiding root must hide submesh {} (got InheritedVisibility=true)",
                    name.as_str()
                );
            }
        }
    }

    #[test]
    fn unexpanded_multi_level_ancestor_always_render_survives_preheat_warmup() {
        use bevy::camera::visibility::NoFrustumCulling;

        let mut app = make_gltf_ready_test_app();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<GltfMeshName>();
        app.add_systems(Update, super::tick_gltf_preheat_warmup);

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));

        let mut sub_world = World::new();
        let grp_keep = sub_world
            .spawn((
                Name::new("Tower_Keep"),
                Transform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();
        let mid_keep = sub_world
            .spawn((
                Name::new("Deck_Keep"),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(grp_keep),
            ))
            .id();
        sub_world.spawn((
            Name::new("Antenna_Leaf"),
            Mesh3d(mesh_h.clone()),
            MeshMaterial3d(base_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ChildOf(mid_keep),
        ));

        let grp_drop = sub_world
            .spawn((
                Name::new("Tower_Drop"),
                Transform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();
        sub_world.spawn((
            Name::new("Shed_Leaf"),
            Mesh3d(mesh_h),
            MeshMaterial3d(base_mat.clone()),
            Transform::IDENTITY,
            Visibility::Inherited,
            ChildOf(grp_drop),
        ));

        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));

        let mut overrides = bevy::platform::collections::HashMap::new();
        overrides.insert(
            "Tower_Keep".to_owned(),
            super::GltfSubMeshOverride {
                visible: true,
                cast_shadows: true,
                receive_shadows: true,
                opacity: 1.0,
                always_render: true,
                ..Default::default()
            },
        );

        app.world_mut().spawn((
            WorldAssetRoot(world_asset_h),
            Transform::IDENTITY,
            GlobalTransform::default(),
            NoFrustumCulling,
            super::GltfPreheatWarmup {
                remaining_frames: 1,
                keep_always_render: false,
            },
            PendingGltfModel {
                slot: 0,
                node_id: "warmup-cascade".to_owned(),
                model_url: "/kits/assets/tower.glb".to_owned(),
                handle: None,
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
                fallback_material: base_mat,
                sub_mesh_overrides: overrides,
            },
        ));

        app.update();
        app.update();
        app.update();

        let mut antenna_no_cull = None;
        let mut shed_no_cull = None;
        for (name, no_cull) in app
            .world_mut()
            .query::<(&Name, Option<&NoFrustumCulling>)>()
            .iter(app.world())
        {
            match name.as_str() {
                "Antenna_Leaf" => antenna_no_cull = Some(no_cull.is_some()),
                "Shed_Leaf" => shed_no_cull = Some(no_cull.is_some()),
                _ => {}
            }
        }
        assert_eq!(antenna_no_cull, Some(true));
        assert_eq!(shed_no_cull, Some(false));
    }

    #[test]
    fn multi_leaf_multi_material_character_binds_exact_primitives_without_global_prim_idx_leak() {
        use bevy::ecs::system::RunSystemOnce;
        use bevy::world_serialization::{WorldAsset, WorldSerializationPlugin};
        use digitaltwin_scene::{
            TwinMaterialDef, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            twin_v2::TwinMaterialKind,
        };

        let make_mat = |id: &str, name: &str, hex: &str, idx: i64, mesh_names: &[&str]| {
            let mut m = TwinMaterialDef {
                id: id.to_owned(),
                name: name.to_owned(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig {
                    albedo_color: hex.to_owned(),
                    metallic: 0.0,
                    roughness: 0.6,
                    ..TwinPbrMaterialConfig::default()
                }),
                ..TwinMaterialDef::default()
            };
            m.extra_props
                .insert("gltfMaterialIndex".to_owned(), TwinPropValue::Int(idx));
            m.extra_props.insert(
                "gltfMeshNames".to_owned(),
                TwinPropValue::StrList(mesh_names.iter().map(|s| (*s).to_owned()).collect()),
            );
            m
        };

        // Mirrors operator.glb / male-student.glb global material indices & multi-primitive meshes:
        // head has local primitives 0=skin (mat 1), 1=eye (mat 4);
        // leg_l has local primitives 0=navy_pants (mat 8), 1=boot_tan (mat 10);
        // torso has vest_orange (mat 11) which previously leaked into `__prim_idx:11` and turned legs orange.
        let mat_navy = make_mat(
            "mat-navy",
            "navy",
            "#1c2c4a",
            0,
            &["操作员_arm_l_primitive0", "操作员_arm_l"],
        );
        let mat_skin = make_mat(
            "mat-skin",
            "skin",
            "#e8b89a",
            1,
            &[
                "操作员_arm_l_primitive1",
                "操作员_arm_l",
                "操作员_head_primitive0",
                "操作员_head",
            ],
        );
        let mat_eye = make_mat(
            "mat-eye",
            "eye",
            "#111111",
            4,
            &["操作员_head_primitive1", "操作员_head"],
        );
        let mat_pants = make_mat(
            "mat-pants",
            "navy_pants",
            "#1b2a44",
            8,
            &[
                "操作员_leg_l_primitive0",
                "操作员_leg_l",
                "操作员_torso_primitive0",
                "操作员_torso",
            ],
        );
        let mat_boot = make_mat(
            "mat-boot",
            "boot_tan",
            "#8c542c",
            10,
            &["操作员_leg_l_primitive1", "操作员_leg_l"],
        );
        let mat_vest = make_mat(
            "mat-vest",
            "vest_orange",
            "#f05a10",
            11,
            &["操作员_torso_primitive1", "操作员_torso"],
        );

        let mut piece = TwinSceneNode {
            id: "op-piece".to_owned(),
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
        piece.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("model-piece-v2".to_owned()),
        );

        let make_leaf = |id: &str, name: &str, primary: &str, bound: &[&str]| {
            let mut n = TwinSceneNode {
                id: id.to_owned(),
                parent_id: Some("op-piece".to_owned()),
                name: name.to_owned(),
                kind: TwinNodeKind::TransformGroup,
                visible: true,
                material_id: Some(primary.to_owned()),
                ..TwinSceneNode::default()
            };
            n.extra_props.insert(
                "kitPieceType".to_owned(),
                TwinPropValue::Str("inline-library-mesh".to_owned()),
            );
            n.extra_props.insert(
                "gltfMeshName".to_owned(),
                TwinPropValue::Str(name.to_owned()),
            );
            n.extra_props.insert(
                "boundMaterialIds".to_owned(),
                TwinPropValue::StrList(bound.iter().map(|s| (*s).to_owned()).collect()),
            );
            n
        };

        let leaf_arm = make_leaf("op-arm-l", "操作员_arm_l", "mat-navy", &["mat-navy", "mat-skin"]);
        let leaf_head = make_leaf("op-head", "操作员_head", "mat-skin", &["mat-skin", "mat-eye"]);
        let leaf_leg = make_leaf("op-leg-l", "操作员_leg_l", "mat-pants", &["mat-pants", "mat-boot"]);
        let leaf_torso = make_leaf("op-torso", "操作员_torso", "mat-pants", &["mat-pants", "mat-vest"]);

        let doc = TwinSceneDocument {
            nodes: vec![piece.clone(), leaf_arm, leaf_head, leaf_leg, leaf_torso],
            materials: vec![mat_navy, mat_skin, mat_eye, mat_pants, mat_boot, mat_vest],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Name>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);

        let piece_clone = piece.clone();
        let doc_clone = doc.clone();
        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &piece_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &piece_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned operator root")
                },
            )
            .expect("spawn operator");

        let pending = app
            .world()
            .entity(root_ent)
            .get::<PendingGltfModel>()
            .expect("PendingGltfModel");
        assert!(
            !pending
                .sub_mesh_overrides
                .keys()
                .any(|k| k.starts_with("__prim_idx:")),
            "multi-leaf character must never leak global __prim_idx overrides: {:?}",
            pending.sub_mesh_overrides.keys().collect::<Vec<_>>()
        );

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let orig_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        let spawn_part = |w: &mut World, part_name: &str, prim_labels: &[&str]| {
            let parent = w
                .spawn((
                    Name::new(part_name.to_owned()),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                ))
                .id();
            for label in prim_labels {
                w.spawn((
                    Name::new((*label).to_owned()),
                    GltfMeshName(part_name.to_owned()),
                    Mesh3d(dummy_mesh.clone()),
                    MeshMaterial3d(orig_mat.clone()),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                    ChildOf(parent),
                ));
            }
        };
        // Spawn arm (2 prims -> idx 0,1), extra dummy meshes to push head/leg indices, then head & leg & torso.
        spawn_part(&mut sub_world, "操作员_arm_l", &["arm_sleeve", "arm_hand"]);
        spawn_part(&mut sub_world, "操作员_head", &["head_skin", "head_eye"]);
        spawn_part(&mut sub_world, "操作员_leg_l", &["leg_pants", "leg_boot"]);
        spawn_part(&mut sub_world, "操作员_torso", &["torso_pants", "torso_vest"]);

        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));
        app.update();
        app.update();
        app.update();

        let world = app.world_mut();
        let pairs: Vec<(String, Handle<StandardMaterial>)> = world
            .query::<(&Name, &MeshMaterial3d<StandardMaterial>)>()
            .iter(world)
            .map(|(n, h)| (n.as_str().to_owned(), h.0.clone()))
            .collect();
        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let color_of = |label: &str| {
            let h = pairs
                .iter()
                .find(|(n, _)| n == label)
                .map(|(_, h)| h)
                .expect("primitive spawned");
            mats.get(h).expect("mat exists").base_color.to_srgba()
        };
        let face = color_of("head_skin");
        let eye = color_of("head_eye");
        let leg = color_of("leg_pants");
        let vest = color_of("torso_vest");
        assert!(
            face.red > 0.80 && face.green > 0.65 && face.blue > 0.50,
            "head_skin must stay peach skin (#e8b89a), got {:?}",
            face
        );
        assert!(
            eye.red < 0.15 && eye.green < 0.15 && eye.blue < 0.15,
            "head_eye must stay dark eye (#111111), got {:?}",
            eye
        );
        assert!(
            leg.blue > leg.red && leg.red < 0.25,
            "leg_pants must stay dark navy (#1b2a44), NOT vest orange, got {:?}",
            leg
        );
        assert!(
            vest.red > 0.85 && vest.green < 0.45 && vest.blue < 0.15,
            "torso_vest must stay hi-vis orange (#f05a10), got {:?}",
            vest
        );
    }

    #[test]
    fn single_fallback_leaf_multi_mesh_vehicle_routes_by_gltf_mesh_names_not_mesh_index() {
        use bevy::ecs::system::RunSystemOnce;
        use bevy::world_serialization::{WorldAsset, WorldSerializationPlugin};
        use digitaltwin_scene::{
            TwinMaterialDef, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            twin_v2::TwinMaterialKind,
        };

        let make_mat = |id: &str, name: &str, hex: &str, idx: i64, mesh_names: &[&str]| {
            let mut m = TwinMaterialDef {
                id: id.to_owned(),
                name: name.to_owned(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig {
                    albedo_color: hex.to_owned(),
                    metallic: 0.0,
                    roughness: 0.4,
                    ..TwinPbrMaterialConfig::default()
                }),
                ..TwinMaterialDef::default()
            };
            m.extra_props
                .insert("gltfMaterialIndex".to_owned(), TwinPropValue::Int(idx));
            m.extra_props.insert(
                "gltfMeshNames".to_owned(),
                TwinPropValue::StrList(mesh_names.iter().map(|s| (*s).to_owned()).collect()),
            );
            m
        };

        // Mirrors 3d-lib-ambulance fallback leaf (`救护车_主体网格`) where traversal mesh_index
        // does NOT match gltfMaterialIndex: cross_h is mesh[1] (should be red), f_bump is mesh[2]
        // (should be dark trim, NOT blue lightbar at material[2]!).
        let mat_red = make_mat("mat-red", "amb_red", "#cc1818", 0, &["SM_cross_h"]);
        let mat_trim = make_mat("mat-trim", "trim", "#1e2228", 1, &["SM_f_bump"]);
        let mat_blue = make_mat("mat-blue", "amb_lbb", "#1050f5", 2, &["SM_lightbar_b"]);

        let mut piece = TwinSceneNode {
            id: "amb-piece".to_owned(),
            name: "救护车1".to_owned(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/kits/modellib/glb/vehicles/ambulance.glb".to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        };
        piece.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("model-piece-v2".to_owned()),
        );

        let mut fallback_leaf = TwinSceneNode {
            id: "amb-fallback-leaf".to_owned(),
            parent_id: Some("amb-piece".to_owned()),
            name: "救护车_主体网格".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        fallback_leaf.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        fallback_leaf.extra_props.insert(
            "boundMaterialIds".to_owned(),
            TwinPropValue::StrList(vec![
                "mat-red".to_owned(),
                "mat-trim".to_owned(),
                "mat-blue".to_owned(),
            ]),
        );

        let doc = TwinSceneDocument {
            nodes: vec![piece.clone(), fallback_leaf],
            materials: vec![mat_red, mat_trim, mat_blue],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.register_type::<Mesh3d>();
        app.register_type::<MeshMaterial3d<StandardMaterial>>();
        app.register_type::<GltfMeshName>();
        app.register_type::<Name>();
        app.register_type::<ChildOf>();
        app.register_type::<Children>();
        app.register_type::<Transform>();
        app.register_type::<GlobalTransform>();
        app.register_type::<TransformTreeChanged>();
        app.register_type::<Visibility>();
        app.register_type::<InheritedVisibility>();
        app.register_type::<ViewVisibility>();
        app.register_type::<bevy::camera::visibility::VisibilityClass>();
        app.add_observer(on_gltf_world_instance_ready);

        let piece_clone = piece.clone();
        let doc_clone = doc.clone();
        let root_ent = app
            .world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>| {
                    let mat_map: bevy::platform::collections::HashMap<&str, &TwinMaterialDef> = doc_clone
                        .materials
                        .iter()
                        .map(|m| (m.id.as_str(), m))
                        .collect();
                    let mut vis_reg = NodeVisualRegistry::default();
                    super::spawn_gltf_model_node(&mut super::NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &piece_clone,
                        twin_doc: &doc_clone,
                        material_map: &mat_map,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        is_night: false,
                        plot_scale: 1.0,
                        weather_mods: Default::default(),
                        selected: false,
                        hovered: false,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        binary_hub: None,
                        visual_registry: &mut vis_reg,
                        fx_diagnostics: None,
                    });
                    vis_reg
                        .get(0, &piece_clone.id)
                        .and_then(|r| r.root_entity)
                        .expect("spawned ambulance root")
                },
            )
            .expect("spawn ambulance");

        let dummy_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let orig_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut sub_world = World::new();
        // Deliberately order meshes so traversal index != material index:
        // mesh_index 0 = SM_lightbar_b (mat 2), mesh_index 1 = SM_cross_h (mat 0), mesh_index 2 = SM_f_bump (mat 1).
        for (node_name, prim_name) in [
            ("SM_lightbar_b", "prim_lightbar"),
            ("SM_cross_h", "prim_cross"),
            ("SM_f_bump", "prim_bumper"),
        ] {
            let parent = sub_world
                .spawn((
                    Name::new(node_name.to_owned()),
                    Transform::IDENTITY,
                    Visibility::Inherited,
                ))
                .id();
            sub_world.spawn((
                Name::new(prim_name.to_owned()),
                GltfMeshName(format!("{node_name}.001")),
                Mesh3d(dummy_mesh.clone()),
                MeshMaterial3d(orig_mat.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ChildOf(parent),
            ));
        }

        let world_asset_h = app
            .world_mut()
            .resource_mut::<Assets<WorldAsset>>()
            .add(WorldAsset::new(sub_world));
        app.world_mut()
            .entity_mut(root_ent)
            .insert(WorldAssetRoot(world_asset_h));
        app.update();
        app.update();
        app.update();

        let world = app.world_mut();
        let pairs: Vec<(String, Handle<StandardMaterial>)> = world
            .query::<(&Name, &MeshMaterial3d<StandardMaterial>)>()
            .iter(world)
            .map(|(n, h)| (n.as_str().to_owned(), h.0.clone()))
            .collect();
        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let color_of = |label: &str| {
            let h = pairs
                .iter()
                .find(|(n, _)| n == label)
                .map(|(_, h)| h)
                .expect("mesh spawned");
            mats.get(h).expect("mat exists").base_color.to_srgba()
        };
        let bumper = color_of("prim_bumper");
        let cross = color_of("prim_cross");
        let lightbar = color_of("prim_lightbar");
        assert!(
            bumper.red < 0.20 && bumper.green < 0.22 && bumper.blue < 0.25,
            "front bumper must stay dark trim (#1e2228), NOT blue lightbar, got {:?}",
            bumper
        );
        assert!(
            cross.red > 0.70 && cross.green < 0.20 && cross.blue < 0.20,
            "side red cross must stay bright red (#cc1818), got {:?}",
            cross
        );
        assert!(
            lightbar.blue > 0.85 && lightbar.red < 0.20,
            "blue lightbar must stay bright blue (#1050f5), got {:?}",
            lightbar
        );
    }

    #[test]
    fn register_gltf_reflect_types_covers_all_bevy_gltf_world_asset_components() {
        use bevy::{
            animation::{AnimatedBy, AnimationTargetId},
            camera::primitives::Aabb,
            camera::visibility::{DynamicSkinnedMeshBounds, NoFrustumCulling},
            gltf::{
                GltfExtras, GltfMaterialExtras, GltfMaterialName, GltfMeshExtras, GltfMeshName,
                GltfSceneExtras, GltfSceneName,
            },
            mesh::{
                morph::{MeshMorphWeights, MorphWeights},
                skinning::SkinnedMesh,
            },
        };

        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            TransformPlugin,
            WorldSerializationPlugin,
        ));
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<bevy::mesh::skinning::SkinnedMeshInverseBindposes>();
        super::register_gltf_reflect_types(&mut app);

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(1.0, 1.0, 1.0));
        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let ibp_h = app
            .world_mut()
            .resource_mut::<Assets<bevy::mesh::skinning::SkinnedMeshInverseBindposes>>()
            .add(bevy::mesh::skinning::SkinnedMeshInverseBindposes::from(
                Vec::<Mat4>::new(),
            ));

        let mut sub_world = World::new();
        let root = sub_world
            .spawn((
                Transform::IDENTITY,
                Visibility::default(),
                Name::new("Scene0"),
                GltfSceneName("Scene0".to_owned()),
                GltfSceneExtras {
                    value: "{}".to_owned(),
                },
                AnimationPlayer::default(),
                AnimationTransitions::default(),
            ))
            .id();
        let joint = sub_world
            .spawn((
                Transform::IDENTITY,
                Visibility::default(),
                Name::new("Joint"),
                AnimationTargetId::from_name(&Name::new("Joint")),
                AnimatedBy(root),
                GltfExtras {
                    value: "{}".to_owned(),
                },
                ChildOf(root),
            ))
            .id();
        let morph_parent = sub_world
            .spawn((
                Transform::IDENTITY,
                Visibility::default(),
                Name::new("MorphNode"),
                MorphWeights::new(vec![0.0], None).expect("morph weights"),
                ChildOf(root),
            ))
            .id();
        sub_world
            .spawn((
                Mesh3d(mesh_h),
                MeshMaterial3d(mat_h),
                Transform::IDENTITY,
                Visibility::default(),
                Name::new("SkinnedMesh"),
                GltfMeshName("Mesh0".to_owned()),
                GltfMaterialName("Mat0".to_owned()),
                GltfExtras {
                    value: "{}".to_owned(),
                },
                GltfMeshExtras {
                    value: "{}".to_owned(),
                },
                GltfMaterialExtras {
                    value: "{}".to_owned(),
                },
                ChildOf(morph_parent),
            ))
            .insert((
                Aabb::default(),
                NoFrustumCulling,
                DynamicSkinnedMeshBounds,
                SkinnedMesh {
                    inverse_bindposes: ibp_h,
                    joints: vec![joint],
                },
                MeshMorphWeights::Reference(morph_parent),
            ));
        sub_world.spawn((
            Camera3d::default(),
            Projection::default(),
            Camera::default(),
            Transform::IDENTITY,
            Visibility::default(),
            ChildOf(root),
        ));
        sub_world.spawn((
            DirectionalLight::default(),
            Transform::IDENTITY,
            Visibility::default(),
            ChildOf(root),
        ));
        sub_world.spawn((
            PointLight::default(),
            Transform::IDENTITY,
            Visibility::default(),
            ChildOf(root),
        ));
        sub_world.spawn((
            SpotLight::default(),
            Transform::IDENTITY,
            Visibility::default(),
            ChildOf(root),
        ));

        let type_registry = app.world().resource::<AppTypeRegistry>().clone();
        let mut entity_map = bevy::ecs::entity::EntityHashMap::default();
        let world_asset = WorldAsset::new(sub_world);
        let result = world_asset.write_to_world_with(
            app.world_mut(),
            &mut entity_map,
            &type_registry,
        );
        assert!(
            result.is_ok(),
            "WorldAsset spawn must succeed without reflect_auto_register: {:?}",
            result.err()
        );
    }
}
