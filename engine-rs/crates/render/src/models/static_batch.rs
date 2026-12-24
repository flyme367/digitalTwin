//! Automatic static `TwinNodeKind::Primitive` chunk batching (`<= 128` nodes / `<= 16,384` verts
//! per chunk, spatially grouped) with zero-flicker single-chunk unbatching on live transform,
//! visibility, or highlight changes.

use std::{
    borrow::Cow,
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
};

use bevy::{
    asset::{RenderAssetUsages, uuid::Uuid},
    camera::{primitives::MeshAabb, visibility::RenderLayers},
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, MeshAccessError, PrimitiveTopology, VertexAttributeValues},
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use digitaltwin_scene::{
    TwinFaceCameraMode, TwinMaterialDef, TwinMaterialKind, TwinNodeKind, TwinNodePayload,
    TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode,
};

use super::{
    GpuOnlyMeshTelemetry,
    clipping::resolve_valid_primitive_clipping_target,
    physics::parse_model_physics_body,
    primitives::{
        apply_vertex_colors, build_primitive_mesh, compute_primitive_world_bounds, extra_prop_bool,
        extra_prop_str, parametric_primitive_mesh_uuid, resolve_billboard_mode,
        resolve_node_alpha_index, sanitized_node_scale,
    },
    role::is_gltf_submesh_proxy_node,
    room_culling::parse_room_volume,
};
use crate::{
    asset_hub::BinaryAssetHub,
    env::SlotSurfaceModifiers,
    materials::{
        AlphaIndexSortOrder, MaterialResolveInput, PendingPbrExtUpgrade,
        build_pending_pbr_ext_upgrade, pbr_ext::material_requests_wireframe, resolve_node_material,
    },
    node_props::{prop_bool, prop_bool_opt},
    postfx::quality::parse_hex_color,
    registry::NodeVisualRegistry,
    scene3d::{
        TwinSceneEntity, canon_f32_bits, legacy_prefab_preset, should_suppress_shadow_casting,
    },
};

/// Minimum eligible primitives sharing a material/state bucket before automatic merging engages.
pub const AUTO_BATCH_MIN_BUCKET_NODES: usize = 32;
/// Maximum number of primitives merged into a single spatial chunk draw call.
pub const AUTO_BATCH_MAX_NODES_PER_CHUNK: usize = 128;
/// Maximum summed vertex count merged into a single spatial chunk draw call.
pub const AUTO_BATCH_MAX_VERTS_PER_CHUNK: usize = 16_384;
const AUTO_BATCH_SPATIAL_CELL_M: f32 = 16.0;

/// Marker attached to automatically merged static primitive chunk entities.
#[derive(Component, Debug, Clone, Copy, PartialEq, Eq)]
pub struct StaticBatchChunk {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Monotonic chunk identifier within the slot.
    pub chunk_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct StaticPrimitiveBatchKey {
    pub material_id: Option<String>,
    pub opacity_bits: u32,
    pub cast_shadows: bool,
    pub receive_shadows: bool,
    pub receive_decals: bool,
    pub receive_ao_area: bool,
    pub alpha_index: i32,
    pub flipped_winding: bool,
    pub no_frustum_culling: bool,
    pub use_vertex_colors: bool,
    pub vertex_tint: Option<String>,
    pub extra_props_fp: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct PrimitiveShapeSpec {
    pub shape: TwinPrimitiveShape,
    pub radius: f32,
    pub hemisphere_ratio: f32,
    pub width: f32,
    pub height: f32,
    pub depth: f32,
    pub subdivisions: u32,
    pub use_vertex_colors: bool,
    pub vertex_tint: Option<String>,
}

impl PrimitiveShapeSpec {
    fn mesh_cache_uuid(&self) -> Uuid {
        let base = parametric_primitive_mesh_uuid(
            self.shape,
            self.radius,
            self.hemisphere_ratio,
            self.width,
            self.height,
            self.depth,
            self.subdivisions,
        );
        if !self.use_vertex_colors && self.vertex_tint.is_none() {
            return base;
        }
        let mut h = DefaultHasher::new();
        base.as_u128().hash(&mut h);
        self.use_vertex_colors.hash(&mut h);
        self.vertex_tint.hash(&mut h);
        Uuid::from_u64_pair(
            base.as_u64_pair().0 ^ h.finish(),
            h.finish().rotate_left(17),
        )
    }

    fn build_mesh(&self) -> Mesh {
        let mut mesh = build_primitive_mesh(
            self.shape,
            self.radius,
            self.hemisphere_ratio,
            self.width,
            self.height,
            self.depth,
            self.subdivisions,
            &[],
        );
        if self.use_vertex_colors {
            let tint = self.vertex_tint.as_deref().and_then(parse_hex_color);
            apply_vertex_colors(&mut mesh, tint);
        }
        mesh
    }
}

#[derive(Debug, Clone)]
pub(crate) struct StaticBatchCandidate<'a> {
    pub node_id: String,
    pub node: Cow<'a, TwinSceneNode>,
    pub parent_entity: Option<Entity>,
    pub base_local_transform: Transform,
    pub base_world_transform: Transform,
    pub world_transform: Transform,
    pub ancestor_ids: Vec<String>,
    pub batch_key: StaticPrimitiveBatchKey,
    pub shape_spec: PrimitiveShapeSpec,
    pub selected: bool,
    pub hovered: bool,
}

pub(crate) struct StaticCandidateContext<'doc, 'ctx> {
    pub node: Cow<'doc, TwinSceneNode>,
    pub twin_doc: &'doc TwinSceneDocument,
    pub node_by_id: &'ctx HashMap<&'doc str, &'doc TwinSceneNode>,
    pub material_map: &'doc HashMap<&'doc str, &'doc TwinMaterialDef>,
    pub has_children_ids: &'ctx HashSet<&'doc str>,
    pub coupled_target_ids: &'ctx HashSet<&'doc str>,
    pub dynamic_unbatched_ids: &'ctx HashSet<String>,
    pub parent_entity: Option<Entity>,
    pub base_local_transform: Transform,
    pub base_world_transform: Transform,
    pub ancestor_ids: Vec<String>,
    pub selected: bool,
    pub hovered: bool,
}

#[derive(Debug, Clone)]
struct StaticBatchMemberEntry {
    node_id: String,
    world_transform: Transform,
    shape_spec: PrimitiveShapeSpec,
}

#[derive(Clone)]
struct ChunkSpawnAppearance {
    base_material: Handle<StandardMaterial>,
    pbr_ext_template: Option<PendingPbrExtUpgrade>,
    cast_shadows: bool,
    receive_shadows: bool,
    no_frustum_culling: bool,
    alpha_index: i32,
}

#[derive(Clone)]
struct StaticBatchChunkRecord {
    entity: Entity,
    members: Vec<StaticBatchMemberEntry>,
    appearance: ChunkSpawnAppearance,
}

/// Per-slot registry of merged static primitive chunks and promoted unbatched node IDs.
#[derive(Default)]
pub(crate) struct SlotStaticBatchState {
    next_chunk_id: u64,
    release_cpu_mesh: bool,
    chunks: HashMap<u64, StaticBatchChunkRecord>,
    pub(crate) member_to_chunk: HashMap<String, u64>,
    pub(crate) ancestor_to_members: HashMap<String, Vec<String>>,
    pub(crate) source_layer_to_member: HashMap<String, String>,
    pub(crate) dynamic_unbatched_ids: HashSet<String>,
}

impl SlotStaticBatchState {
    pub(crate) fn clear_chunks(&mut self) {
        self.chunks.clear();
        self.member_to_chunk.clear();
        self.ancestor_to_members.clear();
        self.source_layer_to_member.clear();
    }

    pub(crate) fn clear_all(&mut self) {
        self.clear_chunks();
        self.dynamic_unbatched_ids.clear();
    }

    #[must_use]
    pub(crate) fn is_empty(&self) -> bool {
        self.chunks.is_empty()
    }

    #[must_use]
    pub(crate) fn resolve_member_or_ancestor_target<'a>(&'a self, id: &'a str) -> &'a str {
        if let Some(member) = self.source_layer_to_member.get(id) {
            member.as_str()
        } else {
            id
        }
    }

    #[must_use]
    pub(crate) fn contains_target(&self, id: &str) -> bool {
        let resolved = self.resolve_member_or_ancestor_target(id);
        self.member_to_chunk.contains_key(resolved)
            || self.ancestor_to_members.contains_key(resolved)
    }

    fn allocate_chunk_id(&mut self) -> u64 {
        self.next_chunk_id = self.next_chunk_id.wrapping_add(1).max(1);
        self.next_chunk_id
    }
}

fn inherited_prop_bool_opt_indexed(
    node_by_id: &HashMap<&str, &TwinSceneNode>,
    node: &TwinSceneNode,
    keys: &[&str],
) -> Option<bool> {
    if let Some(v) = prop_bool_opt(node, keys) {
        return Some(v);
    }
    let mut parent_opt = node.parent_id.as_deref();
    for _ in 0..8 {
        let Some(pid) = parent_opt else { break };
        let Some(&parent) = node_by_id.get(pid) else {
            break;
        };
        if let Some(v) = prop_bool_opt(parent, keys) {
            return Some(v);
        }
        parent_opt = parent.parent_id.as_deref();
    }
    None
}

fn is_ignored_batch_extra_prop(key: &str) -> bool {
    matches!(
        key,
        "sourceLayerId"
            | "boundsHalfExtents"
            | "selectable"
            | "locked"
            | "highlight-on-pick"
            | "highlight-color"
    )
}

fn hash_prop_value(val: &TwinPropValue, h: &mut impl Hasher) {
    match val {
        TwinPropValue::Str(s) => {
            1u8.hash(h);
            s.hash(h);
        }
        TwinPropValue::Bool(b) => {
            2u8.hash(h);
            b.hash(h);
        }
        TwinPropValue::Int(i) => {
            3u8.hash(h);
            i.hash(h);
        }
        TwinPropValue::Float(f) => {
            4u8.hash(h);
            let canonical = if *f == 0.0 || !f.is_finite() {
                0_u64
            } else {
                f.to_bits()
            };
            canonical.hash(h);
        }
        TwinPropValue::Vec3(v) => {
            5u8.hash(h);
            for &c in v {
                canon_f32_bits(c).hash(h);
            }
        }
        TwinPropValue::FloatList(list) => {
            6u8.hash(h);
            list.len().hash(h);
            for &f in list {
                let canonical = if f == 0.0 || !f.is_finite() {
                    0_u64
                } else {
                    f.to_bits()
                };
                canonical.hash(h);
            }
        }
        TwinPropValue::StrList(list) => {
            7u8.hash(h);
            list.hash(h);
        }
    }
}

fn compute_batch_extra_props_fp(node: &TwinSceneNode) -> u64 {
    let mut h = DefaultHasher::new();
    for (k, v) in &node.extra_props {
        if is_ignored_batch_extra_prop(k) {
            continue;
        }
        k.hash(&mut h);
        hash_prop_value(v, &mut h);
    }
    h.finish()
}

fn node_has_state_or_trigger_config(node: &TwinSceneNode) -> bool {
    if node.distance_check.as_ref().is_some_and(|d| d.enabled)
        || node.frustum_check
        || prop_bool(node, &["camera-enter-check", "cameraEnterCheck"], false)
    {
        return true;
    }
    for k in node.extra_props.keys() {
        if k.starts_with("state:")
            || matches!(
                k.as_str(),
                "stateTransitionSec"
                    | "state-transition-sec"
                    | "follow-mesh"
                    | "followMeshId"
                    | "followMesh"
            )
        {
            return true;
        }
    }
    false
}

/// Evaluates whether a primitive node qualifies for automatic static chunk batching.
/// Pushes eligible primitives onto `out_candidates` and returns `None`; otherwise returns
/// `Some(node)` so the caller spawns the node standalone.
pub(crate) fn classify_static_primitive_candidate<'doc, 'ctx>(
    ctx: StaticCandidateContext<'doc, 'ctx>,
    out_candidates: &mut Vec<StaticBatchCandidate<'doc>>,
) -> Option<Box<Cow<'doc, TwinSceneNode>>> {
    let node = &ctx.node;
    if node.kind != TwinNodeKind::Primitive
        || node.id.is_empty()
        || ctx.selected
        || ctx.hovered
        || ctx.dynamic_unbatched_ids.contains(node.id.as_str())
        || is_gltf_submesh_proxy_node(node)
        || ctx.has_children_ids.contains(node.id.as_str())
        || ctx.coupled_target_ids.contains(node.id.as_str())
        || ctx.ancestor_ids.iter().any(|anc| {
            ctx.coupled_target_ids.contains(anc.as_str())
                || ctx.dynamic_unbatched_ids.contains(anc.as_str())
                || ctx
                    .node_by_id
                    .get(anc.as_str())
                    .is_some_and(|n| parse_room_volume(n, Vec3::ONE).is_some())
        })
        || legacy_prefab_preset(node).is_some()
        || node_has_state_or_trigger_config(node)
    {
        return Some(Box::new(ctx.node));
    }

    let map_mesh_part = extra_prop_str(node, "mapMeshPart");
    let map_viz_part = extra_prop_str(node, "mapVizPart");
    let is_decal_node = extra_prop_str(node, "kitPieceType") == Some("decal");
    if map_mesh_part.is_some() || map_viz_part.is_some() || is_decal_node {
        return Some(Box::new(ctx.node));
    }

    let (
        shape,
        radius,
        hemisphere_ratio,
        width,
        height,
        depth,
        subdivisions,
        polygon_points,
        follow_path_rotation,
        receive_decals,
        face_camera,
        skip_shallow_water,
        use_vertex_colors,
        alpha_index,
        vr_ground,
        heat_distortion,
    ) = match &node.payload {
        Some(TwinNodePayload::Primitive {
            shape,
            radius,
            hemisphere_ratio,
            width,
            height,
            depth,
            subdivisions,
            polygon_points,
            follow_path_rotation,
            receive_decals,
            face_camera,
            skip_shallow_water,
            use_vertex_colors,
            alpha_index,
            vr_ground,
            heat_distortion,
            ..
        }) => (
            *shape,
            *radius,
            *hemisphere_ratio,
            *width,
            *height,
            *depth,
            *subdivisions,
            polygon_points.as_slice(),
            *follow_path_rotation,
            *receive_decals,
            *face_camera,
            *skip_shallow_water,
            *use_vertex_colors,
            *alpha_index,
            *vr_ground,
            *heat_distortion,
        ),
        _ => (
            TwinPrimitiveShape::Box,
            0.5,
            1.0,
            1.0,
            1.0,
            1.0,
            12,
            &[][..],
            false,
            false,
            TwinFaceCameraMode::None,
            false,
            false,
            0,
            false,
            false,
        ),
    };

    if shape == TwinPrimitiveShape::PolygonPlane
        || shape == TwinPrimitiveShape::CurvedPatch
        || !polygon_points.is_empty()
        || !node.visible
        || extra_prop_bool(node, "surfaceAuthoringHidden") == Some(true)
        || follow_path_rotation
        || skip_shallow_water
        || vr_ground
        || heat_distortion
        || resolve_billboard_mode(node, face_camera) != TwinFaceCameraMode::None
        || resolve_valid_primitive_clipping_target(node, &ctx.twin_doc.nodes).is_some()
    {
        return Some(Box::new(ctx.node));
    }

    let local_scale = sanitized_node_scale(node.scale);
    let mut world_transform = ctx.base_world_transform;
    world_transform.scale *= local_scale;
    if world_transform.scale.x.abs() < 1e-4
        || world_transform.scale.y.abs() < 1e-4
        || world_transform.scale.z.abs() < 1e-4
        || parse_room_volume(node, local_scale).is_some()
        || parse_model_physics_body(
            0,
            node,
            ctx.base_local_transform.translation,
            local_scale,
            false,
        )
        .is_some()
    {
        return Some(Box::new(ctx.node));
    }

    let mat_def = node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id).copied());
    if mat_def.is_some_and(|m| {
        matches!(m.kind, TwinMaterialKind::Water | TwinMaterialKind::AoRegion)
            || material_requests_wireframe(m)
    }) {
        return Some(Box::new(ctx.node));
    }

    let effective_use_vertex_colors =
        use_vertex_colors || extra_prop_bool(node, "use-vertex-color") == Some(true);
    let vertex_tint = if effective_use_vertex_colors {
        extra_prop_str(node, "vertex-color")
            .or_else(|| extra_prop_str(node, "vertexColor"))
            .map(str::to_owned)
    } else {
        None
    };

    let eff_receive_ao_area = inherited_prop_bool_opt_indexed(
        ctx.node_by_id,
        node,
        &[
            "receive-ao-area",
            "receiveAoArea",
            "receive-ao-region",
            "receiveAoRegion",
        ],
    )
    .unwrap_or(true);
    let eff_receive_decals = inherited_prop_bool_opt_indexed(
        ctx.node_by_id,
        node,
        &[
            "receive-decal",
            "receiveDecal",
            "receiveDecals",
            "receive_decals",
        ],
    )
    .unwrap_or(receive_decals);
    let resolved_alpha_index = resolve_node_alpha_index(node, alpha_index);
    let is_ground_plane = shape == TwinPrimitiveShape::Plane
        && (extra_prop_str(node, "kitPieceType") == Some("ground") || node.position[1] <= 0.5);
    let cast_shadows = !(is_ground_plane || should_suppress_shadow_casting(node));
    let receive_shadows = node.receive_shadows;
    let det = world_transform.scale.x * world_transform.scale.y * world_transform.scale.z;
    let flipped_winding = det < 0.0;
    let no_frustum_culling = prop_bool(
        node,
        &[
            "always-select-as-active-mesh",
            "alwaysSelectAsActiveMesh",
            "always-render",
            "alwaysRender",
            "disableFrustumCulling",
        ],
        false,
    );

    let batch_key = StaticPrimitiveBatchKey {
        material_id: node.material_id.clone(),
        opacity_bits: canon_f32_bits(node.opacity),
        cast_shadows,
        receive_shadows,
        receive_decals: eff_receive_decals,
        receive_ao_area: eff_receive_ao_area,
        alpha_index: resolved_alpha_index,
        flipped_winding,
        no_frustum_culling,
        use_vertex_colors: effective_use_vertex_colors,
        vertex_tint: vertex_tint.clone(),
        extra_props_fp: compute_batch_extra_props_fp(node),
    };

    out_candidates.push(StaticBatchCandidate {
        node_id: node.id.clone(),
        node: ctx.node,
        parent_entity: ctx.parent_entity,
        base_local_transform: ctx.base_local_transform,
        base_world_transform: ctx.base_world_transform,
        world_transform,
        ancestor_ids: ctx.ancestor_ids,
        batch_key,
        shape_spec: PrimitiveShapeSpec {
            shape,
            radius,
            hemisphere_ratio,
            width,
            height,
            depth,
            subdivisions,
            use_vertex_colors: effective_use_vertex_colors,
            vertex_tint,
        },
        selected: ctx.selected,
        hovered: ctx.hovered,
    });
    None
}

#[must_use]
pub(crate) fn merge_primitive_chunk_meshes_with_usage(
    items: &[(&Mesh, Transform)],
    chunk_center: Vec3,
    asset_usage: RenderAssetUsages,
) -> Option<Mesh> {
    let first = items.first()?.0;
    if first.primitive_topology() != PrimitiveTopology::TriangleList || first.count_vertices() == 0
    {
        return None;
    }

    let first_has_norm = first.try_attribute(Mesh::ATTRIBUTE_NORMAL).is_ok();
    let first_has_uv = first.try_attribute(Mesh::ATTRIBUTE_UV_0).is_ok();
    let first_has_col = first.try_attribute(Mesh::ATTRIBUTE_COLOR).is_ok();

    let mut total_verts = 0_usize;
    let mut total_indices = 0_usize;
    let mut all_have_norm = first_has_norm;
    let mut all_have_uv = first_has_uv;
    let mut all_have_col = first_has_col;
    let mut all_indexed = true;

    for &(mesh, _) in items {
        if mesh.primitive_topology() != PrimitiveTopology::TriangleList {
            return None;
        }
        let VertexAttributeValues::Float32x3(pos) =
            mesh.try_attribute(Mesh::ATTRIBUTE_POSITION).ok()?
        else {
            return None;
        };
        let v_count = pos.len();
        if v_count == 0 {
            return None;
        }
        total_verts = total_verts.checked_add(v_count)?;
        all_have_norm &= matches!(
            mesh.try_attribute(Mesh::ATTRIBUTE_NORMAL),
            Ok(VertexAttributeValues::Float32x3(v)) if v.len() == v_count
        );
        all_have_uv &= matches!(
            mesh.try_attribute(Mesh::ATTRIBUTE_UV_0),
            Ok(VertexAttributeValues::Float32x2(v)) if v.len() == v_count
        );
        all_have_col &= matches!(
            mesh.try_attribute(Mesh::ATTRIBUTE_COLOR),
            Ok(VertexAttributeValues::Float32x4(v)) if v.len() == v_count
        );
        match mesh.try_indices() {
            Ok(Indices::U16(idx)) => total_indices = total_indices.checked_add(idx.len())?,
            Ok(Indices::U32(idx)) => total_indices = total_indices.checked_add(idx.len())?,
            Err(MeshAccessError::NotFound) => {
                all_indexed = false;
                total_indices = total_indices.checked_add(v_count)?;
            }
            Err(MeshAccessError::ExtractedToRenderWorld) => return None,
        }
    }

    if u32::try_from(total_verts).is_err() {
        return None;
    }

    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(total_verts);
    let mut normals: Option<Vec<[f32; 3]>> = all_have_norm.then(|| Vec::with_capacity(total_verts));
    let mut uvs: Option<Vec<[f32; 2]>> = all_have_uv.then(|| Vec::with_capacity(total_verts));
    let mut colors: Option<Vec<[f32; 4]>> = all_have_col.then(|| Vec::with_capacity(total_verts));
    let mut indices: Option<Vec<u32>> =
        (all_indexed || items.len() > 1).then(|| Vec::with_capacity(total_indices));

    for &(mesh, tf) in items {
        let VertexAttributeValues::Float32x3(src_pos) =
            mesh.try_attribute(Mesh::ATTRIBUTE_POSITION).ok()?
        else {
            return None;
        };
        let base_v = u32::try_from(positions.len()).ok()?;
        for &p in src_pos {
            let wp = tf.transform_point(Vec3::from_array(p)) - chunk_center;
            positions.push(wp.to_array());
        }
        if let Some(out_n) = normals.as_mut()
            && let Ok(VertexAttributeValues::Float32x3(src_n)) =
                mesh.try_attribute(Mesh::ATTRIBUTE_NORMAL)
        {
            let inv_axis = |s: f32| {
                if s.abs() >= 1e-4 {
                    1.0 / s
                } else if s.is_sign_negative() {
                    -1e4
                } else {
                    1e4
                }
            };
            let inv_scale = Vec3::new(
                inv_axis(tf.scale.x),
                inv_axis(tf.scale.y),
                inv_axis(tf.scale.z),
            );
            for &n in src_n {
                let wn = (tf.rotation * (Vec3::from_array(n) * inv_scale)).normalize_or_zero();
                out_n.push(wn.to_array());
            }
        }
        if let Some(out_u) = uvs.as_mut()
            && let Ok(VertexAttributeValues::Float32x2(src_u)) =
                mesh.try_attribute(Mesh::ATTRIBUTE_UV_0)
        {
            out_u.extend_from_slice(src_u);
        }
        if let Some(out_c) = colors.as_mut()
            && let Ok(VertexAttributeValues::Float32x4(src_c)) =
                mesh.try_attribute(Mesh::ATTRIBUTE_COLOR)
        {
            out_c.extend_from_slice(src_c);
        }
        if let Some(out_i) = indices.as_mut() {
            match mesh.try_indices() {
                Ok(Indices::U16(src_i)) => {
                    for &i in src_i {
                        out_i.push(base_v + u32::from(i));
                    }
                }
                Ok(Indices::U32(src_i)) => {
                    for &i in src_i {
                        out_i.push(base_v + i);
                    }
                }
                Err(MeshAccessError::NotFound) => {
                    for offset in 0..src_pos.len() {
                        out_i.push(base_v + u32::try_from(offset).ok()?);
                    }
                }
                Err(MeshAccessError::ExtractedToRenderWorld) => return None,
            }
        }
    }

    let mut out = Mesh::new(PrimitiveTopology::TriangleList, asset_usage);
    out.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    if let Some(n) = normals {
        out.insert_attribute(Mesh::ATTRIBUTE_NORMAL, n);
    }
    if let Some(u) = uvs {
        out.insert_attribute(Mesh::ATTRIBUTE_UV_0, u);
    }
    if let Some(c) = colors {
        out.insert_attribute(Mesh::ATTRIBUTE_COLOR, c);
    }
    if let Some(i) = indices {
        out.insert_indices(Indices::U32(i));
    }
    if asset_usage == RenderAssetUsages::RENDER_WORLD
        && out
            .try_attribute_option(Mesh::ATTRIBUTE_TANGENT)
            .is_ok_and(|t| t.is_none())
    {
        let _ = out.generate_tangents();
    }
    Some(out)
}

fn spawn_single_chunk_entity(
    chunk_key: (usize, u64),
    render_layer: RenderLayers,
    merged_mesh: Mesh,
    chunk_center: Vec3,
    appearance: &ChunkSpawnAppearance,
    commands: &mut Commands<'_, '_>,
    meshes: &mut Assets<Mesh>,
) -> Entity {
    let (slot, chunk_id) = chunk_key;
    let aabb = merged_mesh.get_aabb();
    let gpu_tel = GpuOnlyMeshTelemetry::from_mesh(&merged_mesh);
    let mesh_handle = meshes.add(merged_mesh);
    let mut ecmd = commands.spawn((
        Mesh3d(mesh_handle),
        MeshMaterial3d(appearance.base_material.clone()),
        Transform::from_translation(chunk_center),
        Visibility::Inherited,
        render_layer,
        TwinSceneEntity {
            slot,
            layer_id: format!("__static_batch__{chunk_id}"),
            is_root: true,
        },
        StaticBatchChunk { slot, chunk_id },
    ));
    if let Some(aabb) = aabb {
        ecmd.insert(aabb);
    }
    if let Some(tel) = gpu_tel {
        ecmd.insert(tel);
    }
    if !appearance.cast_shadows {
        ecmd.insert(NotShadowCaster);
    }
    if !appearance.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    if appearance.no_frustum_culling {
        ecmd.insert(bevy::camera::visibility::NoFrustumCulling);
    }
    if appearance.alpha_index != 0 {
        ecmd.insert(AlphaIndexSortOrder(appearance.alpha_index));
    }
    if let Some(mut pbr_up) = appearance.pbr_ext_template.clone() {
        pbr_up.node_id = format!("__static_batch__{chunk_id}");
        ecmd.insert(pbr_up);
    }
    ecmd.id()
}

fn get_or_build_template_mesh<'m>(
    spec: &PrimitiveShapeSpec,
    template_cache: &'m mut HashMap<Uuid, Mesh>,
) -> &'m Mesh {
    let uuid = spec.mesh_cache_uuid();
    template_cache
        .entry(uuid)
        .or_insert_with(|| spec.build_mesh())
}

pub(crate) struct StaticBatchSpawnParams<'a, 'cw, 'cs> {
    pub slot: usize,
    pub render_layer: &'a RenderLayers,
    pub material_map: &'a HashMap<&'a str, &'a TwinMaterialDef>,
    pub is_night: bool,
    pub weather_mods: SlotSurfaceModifiers,
    pub release_cpu_mesh: bool,
    pub binary_hub: Option<&'a BinaryAssetHub>,
    pub commands: &'a mut Commands<'cw, 'cs>,
    pub meshes: &'a mut Assets<Mesh>,
    pub materials: &'a mut Assets<StandardMaterial>,
    pub visual_registry: &'a mut NodeVisualRegistry,
    pub state: &'a mut SlotStaticBatchState,
}

/// Automatically batches buckets with `>= AUTO_BATCH_MIN_BUCKET_NODES` primitives into
/// spatially sorted chunks (`<= 128` nodes / `<= 16,384` vertices per chunk), returning any
/// smaller buckets or unmergeable primitives to be spawned normally.
pub(crate) fn spawn_static_primitive_batches<'a>(
    candidates: Vec<StaticBatchCandidate<'a>>,
    params: &mut StaticBatchSpawnParams<'_, '_, '_>,
) -> Vec<StaticBatchCandidate<'a>> {
    params.state.release_cpu_mesh = params.release_cpu_mesh;
    if candidates.len() < AUTO_BATCH_MIN_BUCKET_NODES {
        return candidates;
    }

    let mut buckets: HashMap<StaticPrimitiveBatchKey, Vec<StaticBatchCandidate<'a>>> =
        HashMap::new();
    for cand in candidates {
        buckets
            .entry(cand.batch_key.clone())
            .or_default()
            .push(cand);
    }

    let mut unbatched: Vec<StaticBatchCandidate<'a>> = Vec::new();
    let mut template_cache: HashMap<Uuid, Mesh> = HashMap::new();

    for (batch_key, mut group) in buckets {
        if group.len() < AUTO_BATCH_MIN_BUCKET_NODES {
            unbatched.extend(group);
            continue;
        }

        let rep = &group[0];
        let mat_input = MaterialResolveInput {
            node: rep.node.as_ref(),
            material_map: params.material_map,
            is_night: params.is_night,
            weather_mods: params.weather_mods,
            selected: false,
            hovered: false,
            binary_hub: params.binary_hub,
        };
        let base_material = resolve_node_material(&mat_input, params.materials);
        if batch_key.flipped_winding
            && let Some(mut m) = params.materials.get_mut(&base_material)
        {
            m.cull_mode = match m.cull_mode {
                Some(bevy::render::render_resource::Face::Back) => {
                    Some(bevy::render::render_resource::Face::Front)
                }
                Some(bevy::render::render_resource::Face::Front) => {
                    Some(bevy::render::render_resource::Face::Back)
                }
                None => None,
            };
        }
        let mut pbr_ext_template = build_pending_pbr_ext_upgrade(params.slot, &mat_input, &[]);
        if let Some(up) = pbr_ext_template.as_mut() {
            if !batch_key.receive_ao_area {
                up.extension.uniforms.params1.z = 0.0;
            }
            up.extension.uniforms.decal_meta.x = if batch_key.receive_decals { 1.0 } else { 0.0 };
        }
        let appearance = ChunkSpawnAppearance {
            base_material,
            pbr_ext_template,
            cast_shadows: batch_key.cast_shadows,
            receive_shadows: batch_key.receive_shadows,
            no_frustum_culling: batch_key.no_frustum_culling,
            alpha_index: batch_key.alpha_index,
        };

        group.sort_by(|a, b| {
            let cell = |p: Vec3| {
                (
                    (p.x / AUTO_BATCH_SPATIAL_CELL_M).floor() as i32,
                    (p.z / AUTO_BATCH_SPATIAL_CELL_M).floor() as i32,
                    (p.y / AUTO_BATCH_SPATIAL_CELL_M).floor() as i32,
                )
            };
            cell(a.world_transform.translation)
                .cmp(&cell(b.world_transform.translation))
                .then_with(|| a.node_id.cmp(&b.node_id))
        });

        // Pre-warm template meshes once per distinct shape spec across the bucket so
        // mesh attribute checks and vertex counts are O(1) during chunk slicing.
        for cand in &group {
            let _ = get_or_build_template_mesh(&cand.shape_spec, &mut template_cache);
        }

        let mut chunk_start = 0_usize;
        while chunk_start < group.len() {
            let mut chunk_end = chunk_start;
            let mut chunk_verts = 0_usize;
            while chunk_end < group.len()
                && (chunk_end - chunk_start) < AUTO_BATCH_MAX_NODES_PER_CHUNK
            {
                let spec_uuid = group[chunk_end].shape_spec.mesh_cache_uuid();
                let v = template_cache
                    .get(&spec_uuid)
                    .map_or(24, Mesh::count_vertices);
                if chunk_end > chunk_start
                    && chunk_verts.saturating_add(v) > AUTO_BATCH_MAX_VERTS_PER_CHUNK
                {
                    break;
                }
                chunk_verts = chunk_verts.saturating_add(v);
                chunk_end += 1;
            }

            let slice = &group[chunk_start..chunk_end];
            let chunk_center = slice
                .iter()
                .fold(Vec3::ZERO, |acc, c| acc + c.world_transform.translation)
                / (slice.len() as f32);

            let mut merge_items: Vec<(&Mesh, Transform)> = Vec::with_capacity(slice.len());
            for c in slice {
                let uuid = c.shape_spec.mesh_cache_uuid();
                if let Some(m) = template_cache.get(&uuid) {
                    merge_items.push((m, c.world_transform));
                }
            }

            let chunk_asset_usage = if params.release_cpu_mesh {
                RenderAssetUsages::RENDER_WORLD
            } else {
                RenderAssetUsages::default()
            };
            if let Some(merged_mesh) = merge_primitive_chunk_meshes_with_usage(
                &merge_items,
                chunk_center,
                chunk_asset_usage,
            ) {
                let chunk_id = params.state.allocate_chunk_id();
                let chunk_entity = spawn_single_chunk_entity(
                    (params.slot, chunk_id),
                    params.render_layer.clone(),
                    merged_mesh,
                    chunk_center,
                    &appearance,
                    params.commands,
                    params.meshes,
                );
                let mut member_entries = Vec::with_capacity(slice.len());
                for c in slice {
                    let uuid = c.shape_spec.mesh_cache_uuid();
                    let aabb = template_cache.get(&uuid).and_then(Mesh::get_aabb);
                    let bounds = compute_primitive_world_bounds(
                        aabb,
                        c.shape_spec.width,
                        c.shape_spec.height,
                        c.shape_spec.depth,
                        c.world_transform,
                    );
                    params
                        .visual_registry
                        .set_world_bounds(params.slot, &c.node_id, bounds);
                    params.visual_registry.register_static_batch_member(
                        params.slot,
                        &c.node_id,
                        chunk_entity,
                    );
                    params
                        .state
                        .member_to_chunk
                        .insert(c.node_id.clone(), chunk_id);
                    if let Some(TwinPropValue::Str(src_id)) =
                        c.node.extra_props.get("sourceLayerId")
                        && !src_id.is_empty()
                    {
                        params
                            .state
                            .source_layer_to_member
                            .insert(src_id.clone(), c.node_id.clone());
                    }
                    for anc_id in &c.ancestor_ids {
                        params
                            .state
                            .ancestor_to_members
                            .entry(anc_id.clone())
                            .or_default()
                            .push(c.node_id.clone());
                    }
                    member_entries.push(StaticBatchMemberEntry {
                        node_id: c.node_id.clone(),
                        world_transform: c.world_transform,
                        shape_spec: c.shape_spec.clone(),
                    });
                }
                params.state.chunks.insert(
                    chunk_id,
                    StaticBatchChunkRecord {
                        entity: chunk_entity,
                        members: member_entries,
                        appearance: appearance.clone(),
                    },
                );
            } else {
                // Fallback: ensure unmergeable slice spawns cleanly as individual entities.
                unbatched.extend(group[chunk_start..chunk_end].iter().cloned());
            }

            chunk_start = chunk_end;
        }
    }

    unbatched
}

/// Splits `target_ids` (and any batched descendants of ancestor `TransformGroup`s in `target_ids`)
/// out of their owning [`StaticBatchChunk`]s, despawning and rebuilding ONLY the affected chunk(s),
/// and returns the promoted individual node IDs so the caller can spawn them standalone immediately.
pub(crate) fn split_nodes_out_of_static_batch(
    slot: usize,
    target_ids: &[String],
    render_layer: &RenderLayers,
    commands: &mut Commands<'_, '_>,
    meshes: &mut Assets<Mesh>,
    visual_registry: &mut NodeVisualRegistry,
    state: &mut SlotStaticBatchState,
) -> Vec<String> {
    if state.is_empty() || target_ids.is_empty() {
        return Vec::new();
    }

    let mut promoted_set: HashSet<String> = HashSet::new();
    let mut promoted_ids: Vec<String> = Vec::new();
    let mut affected_chunk_ids: HashSet<u64> = HashSet::new();

    for raw_target_id in target_ids {
        let target_id = state
            .resolve_member_or_ancestor_target(raw_target_id)
            .to_owned();
        if let Some(chunk_id) = state.member_to_chunk.remove(target_id.as_str()) {
            if promoted_set.insert(target_id.clone()) {
                promoted_ids.push(target_id.clone());
            }
            state.dynamic_unbatched_ids.insert(target_id.clone());
            visual_registry.clear_static_batch_member(slot, &target_id);
            affected_chunk_ids.insert(chunk_id);
        }
        if let Some(descendants) = state.ancestor_to_members.remove(target_id.as_str()) {
            state.dynamic_unbatched_ids.insert(target_id.clone());
            for member_id in descendants {
                if let Some(chunk_id) = state.member_to_chunk.remove(&member_id) {
                    if promoted_set.insert(member_id.clone()) {
                        promoted_ids.push(member_id.clone());
                    }
                    state.dynamic_unbatched_ids.insert(member_id.clone());
                    visual_registry.clear_static_batch_member(slot, &member_id);
                    affected_chunk_ids.insert(chunk_id);
                }
            }
        }
    }
    if !promoted_set.is_empty() && !state.source_layer_to_member.is_empty() {
        state
            .source_layer_to_member
            .retain(|_, member_id| !promoted_set.contains(member_id));
    }

    if affected_chunk_ids.is_empty() {
        return Vec::new();
    }

    let mut template_cache: HashMap<Uuid, Mesh> = HashMap::new();
    for chunk_id in affected_chunk_ids {
        let Some(old_record) = state.chunks.remove(&chunk_id) else {
            continue;
        };
        commands.entity(old_record.entity).try_despawn();

        let remaining: Vec<StaticBatchMemberEntry> = old_record
            .members
            .into_iter()
            .filter(|m| !promoted_set.contains(&m.node_id))
            .collect();
        if remaining.is_empty() {
            continue;
        }

        let chunk_center = remaining
            .iter()
            .fold(Vec3::ZERO, |acc, m| acc + m.world_transform.translation)
            / (remaining.len() as f32);
        for m in &remaining {
            let _ = get_or_build_template_mesh(&m.shape_spec, &mut template_cache);
        }
        let mut merge_items: Vec<(&Mesh, Transform)> = Vec::with_capacity(remaining.len());
        for m in &remaining {
            let uuid = m.shape_spec.mesh_cache_uuid();
            if let Some(mesh) = template_cache.get(&uuid) {
                merge_items.push((mesh, m.world_transform));
            }
        }
        let remaining_usage = if state.release_cpu_mesh {
            RenderAssetUsages::RENDER_WORLD
        } else {
            RenderAssetUsages::default()
        };
        if let Some(merged_mesh) =
            merge_primitive_chunk_meshes_with_usage(&merge_items, chunk_center, remaining_usage)
        {
            let next_chunk_id = state.allocate_chunk_id();
            let next_entity = spawn_single_chunk_entity(
                (slot, next_chunk_id),
                render_layer.clone(),
                merged_mesh,
                chunk_center,
                &old_record.appearance,
                commands,
                meshes,
            );
            for m in &remaining {
                state
                    .member_to_chunk
                    .insert(m.node_id.clone(), next_chunk_id);
                visual_registry.register_static_batch_member(slot, &m.node_id, next_entity);
            }
            state.chunks.insert(
                next_chunk_id,
                StaticBatchChunkRecord {
                    entity: next_entity,
                    members: remaining,
                    appearance: old_record.appearance,
                },
            );
        } else {
            // Unexpected non-mergeable case: promote remaining members to spawn individually too.
            for m in remaining {
                state.member_to_chunk.remove(&m.node_id);
                state.dynamic_unbatched_ids.insert(m.node_id.clone());
                visual_registry.clear_static_batch_member(slot, &m.node_id);
                if !state.source_layer_to_member.is_empty() {
                    let nid = m.node_id.clone();
                    state
                        .source_layer_to_member
                        .retain(|_, member_id| *member_id != nid);
                }
                if promoted_set.insert(m.node_id.clone()) {
                    promoted_ids.push(m.node_id);
                }
            }
        }
    }

    promoted_ids
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::ecs::system::RunSystemOnce;

    /// Merges a heterogeneous slice of `(template_mesh, world_transform)` into one single-draw-call
    /// `TriangleList` [`Mesh`] centered at `chunk_center`.
    fn merge_primitive_chunk_meshes(
        items: &[(&Mesh, Transform)],
        chunk_center: Vec3,
    ) -> Option<Mesh> {
        merge_primitive_chunk_meshes_with_usage(items, chunk_center, RenderAssetUsages::default())
    }

    #[test]
    fn merge_primitive_chunk_meshes_merges_heterogeneous_shapes_and_guards_normals() {
        let box_m = build_primitive_mesh(TwinPrimitiveShape::Box, 0.5, 1.0, 1.0, 1.0, 1.0, 12, &[]);
        let sphere_m =
            build_primitive_mesh(TwinPrimitiveShape::Sphere, 0.5, 1.0, 1.0, 1.0, 1.0, 12, &[]);
        let cyl_m = build_primitive_mesh(
            TwinPrimitiveShape::Cylinder,
            0.4,
            1.0,
            1.0,
            2.0,
            1.0,
            12,
            &[],
        );
        let items = [
            (
                &box_m,
                Transform::from_xyz(0.0, 1.0, 0.0).with_scale(Vec3::new(1.0, 2.0, 1.0)),
            ),
            (&sphere_m, Transform::from_xyz(3.0, 1.0, 0.0)),
            (&cyl_m, Transform::from_xyz(6.0, 1.0, 0.0)),
        ];
        let center = Vec3::new(3.0, 1.0, 0.0);
        let merged = merge_primitive_chunk_meshes(&items, center).expect("merged mesh");
        assert_eq!(
            merged.count_vertices(),
            box_m.count_vertices() + sphere_m.count_vertices() + cyl_m.count_vertices()
        );
        assert!(merged.try_attribute(Mesh::ATTRIBUTE_NORMAL).is_ok());
        assert!(merged.try_attribute(Mesh::ATTRIBUTE_UV_0).is_ok());
        let indices_len = match merged.try_indices().expect("indices") {
            Indices::U32(v) => v.len(),
            Indices::U16(v) => v.len(),
        };
        assert!(indices_len > 0);
    }

    #[test]
    fn static_batch_key_distinguishes_color_overrides_and_ignores_source_layer_id() {
        let mut n1 = TwinSceneNode {
            id: "b1".into(),
            kind: TwinNodeKind::Primitive,
            material_id: Some("m1".into()),
            ..TwinSceneNode::default()
        };
        n1.extra_props
            .insert("sourceLayerId".into(), TwinPropValue::Str("layer-1".into()));

        let mut n2 = TwinSceneNode {
            id: "b2".into(),
            kind: TwinNodeKind::Primitive,
            material_id: Some("m1".into()),
            ..TwinSceneNode::default()
        };
        n2.extra_props
            .insert("sourceLayerId".into(), TwinPropValue::Str("layer-2".into()));

        assert_eq!(
            compute_batch_extra_props_fp(&n1),
            compute_batch_extra_props_fp(&n2)
        );

        let mut n3 = n2.clone();
        n3.extra_props
            .insert("color".into(), TwinPropValue::Str("#ff0000".into()));
        assert_ne!(
            compute_batch_extra_props_fp(&n1),
            compute_batch_extra_props_fp(&n3)
        );
    }

    #[derive(Resource)]
    struct BatchTestSurfaceRes(
        crate::surface::TwinSurfaceState,
        crate::scene3d::SyncedRevisions,
    );

    fn make_primitive_node(
        id: &str,
        shape: TwinPrimitiveShape,
        pos: [f32; 3],
        material_id: Option<&str>,
    ) -> TwinSceneNode {
        TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            selectable: true,
            material_id: material_id.map(str::to_owned),
            position: pos,
            scale: [1.0, 1.0, 1.0],
            payload: Some(TwinNodePayload::Primitive {
                shape,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
                subdivisions: 12,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        }
    }

    fn make_batch_test_doc(
        nodes: Vec<TwinSceneNode>,
        materials: Vec<TwinMaterialDef>,
        cam_pos: [f32; 3],
        cam_target: [f32; 3],
    ) -> digitaltwin_scene::CanvasDocument {
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode, SceneView,
            ZoomMode,
        };
        CanvasDocument {
            mode: RenderMode::Published,
            active_board: BoardLayerStack {
                id: "batch-test-board".to_owned(),
                name: "batch-test-board".to_owned(),
                view: SceneView::Scene,
                settings: BoardSettings::default(),
                camera: CameraPose {
                    position: cam_pos,
                    target: cam_target,
                },
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    materials,
                    nodes,
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            active_role: digitaltwin_scene::ActiveRole::Board,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        }
    }

    fn build_batch_test_app(doc: digitaltwin_scene::CanvasDocument) -> App {
        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<crate::LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<crate::SceneRuntimeClock>();
        app.init_resource::<crate::Light3dRuntimeState>();
        let mut state = crate::surface::TwinSurfaceState::new(
            doc,
            rustc_hash::FxHashMap::default(),
            rustc_hash::FxHashMap::default(),
            0.0,
        );
        state.sync_viewport_size(800.0, 600.0);
        app.insert_resource(BatchTestSurfaceRes(
            state,
            crate::scene3d::SyncedRevisions::default(),
        ));
        app
    }

    fn run_batch_test_sync(app: &mut App) {
        use bevy::ecs::system::RunSystemOnce;
        app.world_mut()
            .run_system_once(
                |mut res: ResMut<BatchTestSurfaceRes>,
                 mut commands: Commands,
                 mut meshes: ResMut<Assets<Mesh>>,
                 mut materials: ResMut<Assets<StandardMaterial>>,
                 mut clouds: ResMut<Assets<crate::LocalizedCloudMaterial>>,
                 mut registry: ResMut<NodeVisualRegistry>,
                 clock: Res<crate::SceneRuntimeClock>,
                 light3d: Res<crate::Light3dRuntimeState>,
                 existing: Query<(Entity, &TwinSceneEntity)>| {
                    let BatchTestSurfaceRes(state, revisions) = &mut *res;
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    crate::scene3d::sync_slot_3d_with_context(crate::scene3d::Scene3dSyncContext {
                        slot: 0,
                        state,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: None,
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("run batch sync");
        app.update();
    }

    #[test]
    fn static_primitive_auto_batching_threshold_merging_picking_and_telemetry() {
        use bevy::ecs::system::RunSystemOnce;
        // 1. Below threshold (< 32): all primitives stay standalone (0 batch chunks).
        let below_nodes: Vec<TwinSceneNode> = (0..31)
            .map(|i| {
                make_primitive_node(
                    &format!("small_{i}"),
                    TwinPrimitiveShape::Box,
                    [i as f32 * 2.0, 0.0, 0.0],
                    None,
                )
            })
            .collect();
        let mut small_app = build_batch_test_app(make_batch_test_doc(
            below_nodes,
            Vec::new(),
            [0.0, 15.0, 15.0],
            [0.0, 0.0, 0.0],
        ));
        run_batch_test_sync(&mut small_app);
        let chunk_count_small = small_app
            .world_mut()
            .query::<&StaticBatchChunk>()
            .iter(small_app.world())
            .count();
        assert_eq!(chunk_count_small, 0, "below 32 nodes must not auto-batch");
        {
            let reg = small_app.world().resource::<NodeVisualRegistry>();
            for i in 0..31 {
                let id = format!("small_{i}");
                assert!(!reg.is_static_batched(0, &id));
                assert!(reg.get(0, &id).and_then(|r| r.root_entity).is_some());
            }
        }

        // 2. 200 mixed Box/Sphere/Cylinder sharing default material -> 2 chunks, exact telemetry & picking.
        let mut mixed_nodes = Vec::with_capacity(200);
        let mut expected_vertices = 0_u32;
        let box_v = build_primitive_mesh(TwinPrimitiveShape::Box, 0.5, 1.0, 1.0, 1.0, 1.0, 12, &[])
            .count_vertices() as u32;
        let sphere_v =
            build_primitive_mesh(TwinPrimitiveShape::Sphere, 0.5, 1.0, 1.0, 1.0, 1.0, 12, &[])
                .count_vertices() as u32;
        let cyl_v = build_primitive_mesh(
            TwinPrimitiveShape::Cylinder,
            0.5,
            1.0,
            1.0,
            1.0,
            1.0,
            12,
            &[],
        )
        .count_vertices() as u32;
        for i in 0..200 {
            let shape = if i < 80 {
                expected_vertices += box_v;
                TwinPrimitiveShape::Box
            } else if i < 140 {
                expected_vertices += sphere_v;
                TwinPrimitiveShape::Sphere
            } else {
                expected_vertices += cyl_v;
                TwinPrimitiveShape::Cylinder
            };
            let pos = if i == 0 {
                [0.0, 0.0, 0.0]
            } else {
                [(i as f32) * 3.0, 0.0, 0.0]
            };
            mixed_nodes.push(make_primitive_node(
                &format!("prim_{i:03}"),
                shape,
                pos,
                None,
            ));
        }
        let mut large_app = build_batch_test_app(make_batch_test_doc(
            mixed_nodes,
            Vec::new(),
            [0.0, 10.0, 0.01],
            [0.0, 0.0, 0.0],
        ));
        run_batch_test_sync(&mut large_app);

        let chunk_ents: Vec<Entity> = large_app
            .world_mut()
            .query_filtered::<Entity, With<StaticBatchChunk>>()
            .iter(large_app.world())
            .collect();
        assert_eq!(chunk_ents.len(), 2, "200 boxes should pack into 2 chunks");
        for chunk_e in chunk_ents {
            large_app
                .world_mut()
                .entity_mut(chunk_e)
                .remove::<ViewVisibility>();
        }
        let (draw_calls, verts, _bytes) = large_app
            .world_mut()
            .run_system_once(
                |meshes: Res<Assets<Mesh>>,
                 telemetry_q: crate::scene3d::SlotDrawTelemetryQueries<'_, '_>| {
                    crate::scene3d::compute_slot_draw_telemetry(0, &meshes, &telemetry_q)
                },
            )
            .expect("telemetry");
        assert_eq!(draw_calls, 2);
        assert_eq!(verts, expected_vertices);

        {
            let reg = large_app.world().resource::<NodeVisualRegistry>();
            for i in 0..200 {
                let id = format!("prim_{i:03}");
                assert!(
                    reg.is_static_batched(0, &id),
                    "{id} should be static-batched"
                );
                let bounds = reg
                    .get(0, &id)
                    .and_then(|r| r.world_bounds)
                    .expect("per-member world bounds");
                let expected_x = if i == 0 { 0.0 } else { (i as f32) * 3.0 };
                assert!((bounds.center[0] - expected_x).abs() < 1e-3);
            }
        }
        {
            let res = large_app.world().resource::<BatchTestSurfaceRes>();
            assert_eq!(
                res.0.pick_3d_node_at(400.0, 300.0, true).as_deref(),
                Some("prim_000")
            );
        }
    }

    #[test]
    fn static_primitive_auto_batching_excludes_dynamic_and_special_primitives() {
        use digitaltwin_scene::{TwinMaterialKind, TwinWaterMaterialConfig};

        let mut nodes: Vec<TwinSceneNode> = (0..35)
            .map(|i| {
                make_primitive_node(
                    &format!("norm_{i:02}"),
                    TwinPrimitiveShape::Box,
                    [(i as f32) * 2.5, 0.0, 0.0],
                    None,
                )
            })
            .collect();

        // 1. Water material
        nodes.push(make_primitive_node(
            "ex_water",
            TwinPrimitiveShape::Box,
            [-5.0, 0.0, 0.0],
            Some("mat-water"),
        ));
        // 2. Billboard primitive
        let mut ex_billboard = make_primitive_node(
            "ex_billboard",
            TwinPrimitiveShape::Box,
            [-8.0, 0.0, 0.0],
            None,
        );
        if let Some(TwinNodePayload::Primitive { face_camera, .. }) = ex_billboard.payload.as_mut()
        {
            *face_camera = TwinFaceCameraMode::Always;
        }
        nodes.push(ex_billboard);
        // 3. RoomVolume
        let mut ex_room =
            make_primitive_node("ex_room", TwinPrimitiveShape::Box, [-11.0, 0.0, 0.0], None);
        if let Some(TwinNodePayload::Primitive { is_room, .. }) = ex_room.payload.as_mut() {
            *is_room = true;
        }
        ex_room
            .extra_props
            .insert("room".into(), TwinPropValue::Bool(true));
        nodes.push(ex_room);
        // 4. ClipPlaneCutter targeting "norm_00" (excludes both clipper and norm_00)
        let mut ex_clipper =
            make_primitive_node("ex_clipper", TwinPrimitiveShape::Box, [0.0, 0.0, 0.0], None);
        ex_clipper
            .extra_props
            .insert("clippingEnabled".into(), TwinPropValue::Bool(true));
        if let Some(TwinNodePayload::Primitive {
            clipping_target_id, ..
        }) = ex_clipper.payload.as_mut()
        {
            *clipping_target_id = Some("norm_00".to_owned());
        }
        nodes.push(ex_clipper);
        // 5. ModelPhysicsBody
        let mut ex_physics = make_primitive_node(
            "ex_physics",
            TwinPrimitiveShape::Box,
            [-14.0, 0.0, 0.0],
            None,
        );
        ex_physics
            .extra_props
            .insert("enablePhysics".into(), TwinPropValue::Bool(true));
        nodes.push(ex_physics);
        // 6. State variants (`state:*`)
        let mut ex_state =
            make_primitive_node("ex_state", TwinPrimitiveShape::Box, [-17.0, 0.0, 0.0], None);
        ex_state.extra_props.insert(
            "state:alarm".into(),
            TwinPropValue::Str("{\"color\":\"#ff0000\"}".into()),
        );
        nodes.push(ex_state);
        // 7. Heat distortion
        let mut ex_heat =
            make_primitive_node("ex_heat", TwinPrimitiveShape::Box, [-20.0, 0.0, 0.0], None);
        if let Some(TwinNodePayload::Primitive {
            heat_distortion, ..
        }) = ex_heat.payload.as_mut()
        {
            *heat_distortion = true;
        }
        nodes.push(ex_heat);
        // 8. mapMeshPart
        let mut ex_map =
            make_primitive_node("ex_map", TwinPrimitiveShape::Box, [-23.0, 0.0, 0.0], None);
        ex_map
            .extra_props
            .insert("mapMeshPart".into(), TwinPropValue::Str("surface".into()));
        nodes.push(ex_map);
        // 9. PathAnimation + target primitive `ex_path_target`
        nodes.push(make_primitive_node(
            "ex_path_target",
            TwinPrimitiveShape::Box,
            [-26.0, 0.0, 0.0],
            None,
        ));
        nodes.push(TwinSceneNode {
            id: "path_anim_node".into(),
            name: "path_anim".into(),
            kind: TwinNodeKind::PathAnimation,
            visible: true,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "ex_path_target".into(),
                waypoints: vec![[0.0, 0.0, 0.0], [5.0, 0.0, 0.0]],
                trail_kind: digitaltwin_scene::TwinPathTrailKind::Pipe,
                trail_size: 0.5,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: true,
                speed: 1.0,
                start_frame: 0.0,
                end_frame: 10.0,
                ext: Box::default(),
            }),
            ..TwinSceneNode::default()
        });
        // 10. Primitive with child primitive
        nodes.push(make_primitive_node(
            "ex_parent",
            TwinPrimitiveShape::Box,
            [-29.0, 0.0, 0.0],
            None,
        ));
        let mut ex_child =
            make_primitive_node("ex_child", TwinPrimitiveShape::Box, [0.0, 2.0, 0.0], None);
        ex_child.parent_id = Some("ex_parent".into());
        nodes.push(ex_child);

        let water_mat = TwinMaterialDef {
            id: "mat-water".into(),
            name: "水体".into(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig::default()),
            ..TwinMaterialDef::default()
        };
        let mut app = build_batch_test_app(make_batch_test_doc(
            nodes,
            vec![water_mat],
            [0.0, 15.0, 20.0],
            [0.0, 0.0, 0.0],
        ));
        run_batch_test_sync(&mut app);

        let chunk_count = app
            .world_mut()
            .query::<&StaticBatchChunk>()
            .iter(app.world())
            .count();
        assert_eq!(
            chunk_count, 1,
            "eligible normal primitives should still batch"
        );

        let reg = app.world().resource::<NodeVisualRegistry>();
        for i in 1..35 {
            let id = format!("norm_{i:02}");
            assert!(reg.is_static_batched(0, &id), "{id} should be batched");
        }
        for excluded_id in [
            "norm_00",
            "ex_water",
            "ex_billboard",
            "ex_room",
            "ex_clipper",
            "ex_physics",
            "ex_state",
            "ex_heat",
            "ex_map",
            "ex_path_target",
            "ex_parent",
        ] {
            assert!(
                !reg.is_static_batched(0, excluded_id),
                "{excluded_id} must NOT be static-batched"
            );
        }
    }

    #[test]
    fn runtime_static_batch_releases_cpu_mesh_while_preserving_aabb_and_telemetry() {
        let mut nodes = Vec::with_capacity(40);
        for i in 0..40 {
            nodes.push(make_primitive_node(
                &format!("rt_{i:02}"),
                TwinPrimitiveShape::Box,
                [(i as f32) * 2.5, 0.0, 0.0],
                None,
            ));
        }
        let mut app = build_batch_test_app(make_batch_test_doc(
            nodes,
            Vec::new(),
            [0.0, 10.0, 20.0],
            [20.0, 0.0, 0.0],
        ));
        run_batch_test_sync(&mut app);

        let chunk_data: Vec<(Entity, Handle<Mesh>)> = app
            .world_mut()
            .query_filtered::<(Entity, &Mesh3d), With<StaticBatchChunk>>()
            .iter(app.world())
            .map(|(e, m)| (e, m.0.clone()))
            .collect();
        assert!(
            !chunk_data.is_empty(),
            "expected runtime static batch chunks"
        );

        let mut expected_verts = 0_u32;
        for (chunk_e, mesh_h) in &chunk_data {
            app.world_mut()
                .entity_mut(*chunk_e)
                .remove::<ViewVisibility>();
            assert!(
                app.world()
                    .entity(*chunk_e)
                    .get::<bevy::camera::primitives::Aabb>()
                    .is_some(),
                "chunk entity must carry precomputed Aabb"
            );
            let tel = app
                .world()
                .entity(*chunk_e)
                .get::<GpuOnlyMeshTelemetry>()
                .expect("chunk entity must carry GpuOnlyMeshTelemetry");
            assert!(tel.vertex_count > 0);
            expected_verts = expected_verts.saturating_add(tel.vertex_count);

            let mut meshes = app.world_mut().resource_mut::<Assets<Mesh>>();
            let mut mesh = meshes.get_mut(mesh_h).expect("chunk mesh");
            assert_eq!(mesh.asset_usage, RenderAssetUsages::RENDER_WORLD);
            // Simulate Bevy RenderWorld extraction: clears CPU attributes while keeping GPU usage.
            let _ = mesh.take_gpu_data().expect("take_gpu_data succeeds");
        }

        let (draw_calls, verts, bytes) = app
            .world_mut()
            .run_system_once(
                |meshes: Res<Assets<Mesh>>,
                 telemetry_q: crate::scene3d::SlotDrawTelemetryQueries<'_, '_>| {
                    crate::scene3d::compute_slot_draw_telemetry(0, &meshes, &telemetry_q)
                },
            )
            .expect("telemetry");
        assert_eq!(draw_calls, chunk_data.len() as u32);
        assert_eq!(verts, expected_verts);
        assert_eq!(bytes, (expected_verts as usize) * 12);
    }
}
