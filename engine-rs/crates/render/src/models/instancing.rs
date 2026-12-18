//! GPU-batched `InstancedMesh` (`ThinInstance` + `lod_distance` culling) and `ParametricLine`
//! (`Solid`, `Dashed`, `SegmentGroup`) rendering (`F9.6`, `U8.2`).

use std::collections::{HashMap, HashSet};

use bevy::{
    asset::RenderAssetUsages,
    camera::{
        primitives::{Aabb, MeshAabb},
        visibility::RenderLayers,
    },
    gltf::{Gltf, GltfMesh, GltfMeshName},
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, MeshAccessError, PrimitiveTopology, VertexAttributeValues},
    prelude::*,
};
use digitaltwin_scene::{
    TwinFaceCameraMode, TwinLineKind, TwinLineSegment, TwinNodeKind, TwinNodePayload,
    TwinPropValue, TwinSceneDocument, TwinSceneNode, TwinTransform3d, TwinViewportShading,
};

use crate::{
    asset_hub::BinaryAssetHub,
    materials::{
        AlphaIndexSortOrder, MaterialResolveInput, PendingPbrExtUpgrade,
        build_pending_pbr_ext_upgrade, resolve_node_material,
    },
    models::{
        GpuOnlyMeshTelemetry,
        clipping::ClipLeafTarget,
        gltf_loader::{PendingGltfModel, flip_cull_mode},
        mesh_formats::ModelsMeshCache,
        primitives::{
            BillboardMode, resolve_billboard_mode, resolve_node_alpha_index, sanitized_node_scale,
        },
        room_culling::parse_room_volume,
    },
    plotting::attach_trigger_target_if_needed,
    postfx::parse_hex_color,
    registry::NodeWorldBounds,
    scene3d::{NodeSpawnContext, TwinSceneEntity, should_suppress_shadow_casting},
};

/// Pending `InstancedMesh` awaiting its source mesh from `BinaryAssetHub`, `ModelsMeshCache`,
/// or an ancestor/sibling `GltfModel` hierarchy.
#[derive(Component, Debug, Clone)]
pub struct PendingInstancedMesh {
    pub slot: usize,
    pub node_id: String,
    pub node_name: String,
    pub source_model_url: String,
    pub instances: Vec<TwinTransform3d>,
    pub lod_distance: f32,
    pub base_material: Handle<StandardMaterial>,
    pub override_material: bool,
    pub root_negative_det: bool,
    pub cast_shadows: bool,
    pub receive_shadows: bool,
    pub release_cpu_mesh: bool,
    pub resolved: bool,
    pub failed: bool,
}

/// Per-instance camera-distance LOD culling threshold (`lod_distance > 0.0`).
#[derive(Component, Debug, Clone, Copy)]
pub struct LodDistanceCull {
    pub slot: usize,
    pub max_distance: f32,
}

/// Marks an unmerged `InstancedMesh` child entity belonging to a GPU-instanced draw batch.
///
/// Bevy automatically batches entities sharing `(Handle<Mesh>, Handle<StandardMaterial>)`, so
/// frame telemetry counts one draw call per unique `(slot, root_id, flipped)` batch key.
#[derive(Component, Debug, Clone, PartialEq, Eq, Hash)]
pub struct InstancedDrawBatchKey {
    pub slot: usize,
    pub root_id: String,
    pub flipped: bool,
}

const CHUNK_MERGE_THRESHOLD: usize = 16;
const MAX_MERGED_CHUNKS: usize = 16;

fn instance_transform(t: &TwinTransform3d) -> Transform {
    let pos = Vec3::new(
        if t.position[0].is_finite() {
            t.position[0]
        } else {
            0.0
        },
        if t.position[1].is_finite() {
            t.position[1]
        } else {
            0.0
        },
        if t.position[2].is_finite() {
            t.position[2]
        } else {
            0.0
        },
    );
    let rot = Quat::from_euler(
        EulerRot::YXZ,
        t.rotation_deg[1].to_radians(),
        t.rotation_deg[0].to_radians(),
        t.rotation_deg[2].to_radians(),
    );
    let scale = sanitized_node_scale(t.scale);
    Transform::from_translation(pos)
        .with_rotation(rot)
        .with_scale(scale)
}

struct InstanceBatchParams<'a> {
    root: Entity,
    slot: usize,
    node_id: &'a str,
    mesh: Handle<Mesh>,
    mesh_aabb: Option<Aabb>,
    mesh_telemetry: Option<GpuOnlyMeshTelemetry>,
    material: Handle<StandardMaterial>,
    root_negative_det: bool,
    instances: &'a [TwinTransform3d],
    lod_distance: f32,
    cast_shadows: bool,
    receive_shadows: bool,
    release_cpu_mesh: bool,
    alpha_index: i32,
    pbr_ext: Option<&'a PendingPbrExtUpgrade>,
}

fn finalize_merged_instance_mesh(mut mesh: Mesh, release_cpu_mesh: bool) -> Mesh {
    if release_cpu_mesh {
        mesh.asset_usage = RenderAssetUsages::RENDER_WORLD;
        if mesh
            .try_attribute_option(Mesh::ATTRIBUTE_TANGENT)
            .is_ok_and(|t| t.is_none())
        {
            let _ = mesh.generate_tangents();
        }
    }
    mesh
}

fn merge_instance_chunk_mesh(
    template: &Mesh,
    transforms: &[Transform],
    chunk_center: Vec3,
    release_cpu_mesh: bool,
) -> Option<Mesh> {
    if transforms.is_empty()
        || template.primitive_topology() != PrimitiveTopology::TriangleList
        || template.count_vertices() == 0
    {
        return None;
    }

    let attrs: Vec<_> = template.try_attributes().ok()?.collect();
    let only_standard_attrs = attrs.iter().all(|(attr, vals)| {
        (attr.id == Mesh::ATTRIBUTE_POSITION.id
            && matches!(vals, VertexAttributeValues::Float32x3(_)))
            || (attr.id == Mesh::ATTRIBUTE_NORMAL.id
                && matches!(vals, VertexAttributeValues::Float32x3(_)))
            || (attr.id == Mesh::ATTRIBUTE_UV_0.id
                && matches!(vals, VertexAttributeValues::Float32x2(_)))
            || (attr.id == Mesh::ATTRIBUTE_COLOR.id
                && matches!(vals, VertexAttributeValues::Float32x4(_)))
    });

    if only_standard_attrs {
        let VertexAttributeValues::Float32x3(src_pos) =
            template.try_attribute(Mesh::ATTRIBUTE_POSITION).ok()?
        else {
            return None;
        };
        let src_norm = match template.try_attribute(Mesh::ATTRIBUTE_NORMAL) {
            Ok(VertexAttributeValues::Float32x3(v)) => Some(v.as_slice()),
            _ => None,
        };
        let src_uv = match template.try_attribute(Mesh::ATTRIBUTE_UV_0) {
            Ok(VertexAttributeValues::Float32x2(v)) => Some(v.as_slice()),
            _ => None,
        };
        let src_col = match template.try_attribute(Mesh::ATTRIBUTE_COLOR) {
            Ok(VertexAttributeValues::Float32x4(v)) => Some(v.as_slice()),
            _ => None,
        };
        let src_indices: Option<Vec<u32>> = match template.try_indices() {
            Ok(Indices::U16(idx)) => Some(idx.iter().map(|&i| u32::from(i)).collect()),
            Ok(Indices::U32(idx)) => Some(idx.clone()),
            Err(MeshAccessError::NotFound) => None,
            Err(MeshAccessError::ExtractedToRenderWorld) => return None,
        };

        let v_per_inst = src_pos.len();
        let total_verts = v_per_inst.checked_mul(transforms.len())?;
        if u32::try_from(total_verts).is_err() {
            return None;
        }

        let mut positions: Vec<[f32; 3]> = Vec::with_capacity(total_verts);
        let mut normals: Option<Vec<[f32; 3]>> = src_norm.map(|_| Vec::with_capacity(total_verts));
        let mut uvs: Option<Vec<[f32; 2]>> = src_uv.map(|_| Vec::with_capacity(total_verts));
        let mut colors: Option<Vec<[f32; 4]>> = src_col.map(|_| Vec::with_capacity(total_verts));
        let mut indices: Option<Vec<u32>> = src_indices
            .as_ref()
            .map(|idx| Vec::with_capacity(idx.len().saturating_mul(transforms.len())));

        for tf in transforms {
            let base_v = u32::try_from(positions.len()).ok()?;
            for &p in src_pos {
                let wp = tf.transform_point(Vec3::from_array(p)) - chunk_center;
                positions.push(wp.to_array());
            }
            if let (Some(sn), Some(out_n)) = (src_norm, normals.as_mut()) {
                for &n in sn {
                    let wn = (tf.rotation * (Vec3::from_array(n) / tf.scale)).normalize_or_zero();
                    out_n.push(wn.to_array());
                }
            }
            if let (Some(su), Some(out_u)) = (src_uv, uvs.as_mut()) {
                out_u.extend_from_slice(su);
            }
            if let (Some(sc), Some(out_c)) = (src_col, colors.as_mut()) {
                out_c.extend_from_slice(sc);
            }
            if let (Some(si), Some(out_i)) = (src_indices.as_ref(), indices.as_mut()) {
                for &i in si {
                    out_i.push(base_v + i);
                }
            }
        }

        let mut mesh = Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        );
        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
        if let Some(n) = normals {
            mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, n);
        }
        if let Some(u) = uvs {
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, u);
        }
        if let Some(c) = colors {
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, c);
        }
        if let Some(i) = indices {
            mesh.insert_indices(Indices::U32(i));
        }
        return Some(finalize_merged_instance_mesh(mesh, release_cpu_mesh));
    }

    let mut template_u32 = template.clone();
    match template_u32.try_indices() {
        Ok(Indices::U16(idx)) => {
            let converted: Vec<u32> = idx.iter().map(|&i| u32::from(i)).collect();
            template_u32.insert_indices(Indices::U32(converted));
        }
        Ok(Indices::U32(_)) | Err(MeshAccessError::NotFound) => {}
        Err(MeshAccessError::ExtractedToRenderWorld) => return None,
    }
    let mut merged: Option<Mesh> = None;
    for tf in transforms {
        let rel_tf = Transform::from_translation(tf.translation - chunk_center)
            .with_rotation(tf.rotation)
            .with_scale(tf.scale);
        let transformed = template_u32.clone().try_transformed_by(rel_tf).ok()?;
        match &mut merged {
            Some(acc) => {
                acc.merge(&transformed).ok()?;
            }
            None => {
                merged = Some(transformed);
            }
        }
    }
    merged.map(|m| finalize_merged_instance_mesh(m, release_cpu_mesh))
}

fn resolve_flipped_material(
    base_material: &Handle<StandardMaterial>,
    flipped_cache: &mut Option<Handle<StandardMaterial>>,
    materials: &mut Assets<StandardMaterial>,
) -> Handle<StandardMaterial> {
    if let Some(flipped) = flipped_cache {
        flipped.clone()
    } else if let Some(base) = materials.get(base_material) {
        let mut cloned = base.clone();
        cloned.cull_mode = flip_cull_mode(cloned.cull_mode);
        let added = materials.add(cloned);
        *flipped_cache = Some(added.clone());
        added
    } else {
        base_material.clone()
    }
}

fn spawn_instance_children(
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    params: InstanceBatchParams<'_>,
) {
    let rl = RenderLayers::layer(params.slot);
    let mut flipped_material: Option<Handle<StandardMaterial>> = None;

    if params.instances.len() > CHUNK_MERGE_THRESHOLD
        && let Some(template_mesh) = meshes.get(&params.mesh).cloned()
    {
        let mut normal_tfs = Vec::new();
        let mut flipped_tfs = Vec::new();
        for inst in params.instances {
            let tf = instance_transform(inst);
            let inst_neg = (tf.scale.x * tf.scale.y * tf.scale.z) < 0.0;
            if inst_neg ^ params.root_negative_det {
                flipped_tfs.push(tf);
            } else {
                normal_tfs.push(tf);
            }
        }

        let groups_non_empty =
            usize::from(!normal_tfs.is_empty()) + usize::from(!flipped_tfs.is_empty());
        let max_chunks_per_group = if groups_non_empty > 1 {
            (MAX_MERGED_CHUNKS / 2).max(1)
        } else {
            MAX_MERGED_CHUNKS
        };

        let mut built_chunks: Vec<(Mesh, Transform, Handle<StandardMaterial>)> = Vec::new();
        let mut merge_ok = true;
        for (tfs, is_flipped) in [(&normal_tfs, false), (&flipped_tfs, true)] {
            if tfs.is_empty() {
                continue;
            }
            let mat_handle = if is_flipped {
                resolve_flipped_material(&params.material, &mut flipped_material, materials)
            } else {
                params.material.clone()
            };
            let chunk_size = tfs.len().div_ceil(max_chunks_per_group).max(1);
            for chunk in tfs.chunks(chunk_size) {
                let chunk_center = chunk.iter().fold(Vec3::ZERO, |acc, t| acc + t.translation)
                    / (chunk.len() as f32);
                if let Some(chunk_mesh) = merge_instance_chunk_mesh(
                    &template_mesh,
                    chunk,
                    chunk_center,
                    params.release_cpu_mesh,
                ) {
                    built_chunks.push((
                        chunk_mesh,
                        Transform::from_translation(chunk_center),
                        mat_handle.clone(),
                    ));
                } else {
                    merge_ok = false;
                    break;
                }
            }
            if !merge_ok {
                break;
            }
        }

        if merge_ok && !built_chunks.is_empty() {
            for (chunk_mesh, chunk_tf, mat_handle) in built_chunks {
                let chunk_aabb = chunk_mesh.get_aabb();
                let chunk_tel = GpuOnlyMeshTelemetry::from_mesh(&chunk_mesh);
                let mesh_handle = meshes.add(chunk_mesh);
                let mut child = commands.spawn((
                    Mesh3d(mesh_handle),
                    MeshMaterial3d(mat_handle),
                    chunk_tf,
                    Visibility::Inherited,
                    rl.clone(),
                    TwinSceneEntity {
                        slot: params.slot,
                        layer_id: params.node_id.to_owned(),
                        is_root: false,
                    },
                    ClipLeafTarget {
                        slot: params.slot,
                        node_id: params.node_id.to_owned(),
                    },
                    ChildOf(params.root),
                ));
                if let Some(aabb) = chunk_aabb {
                    child.insert(aabb);
                }
                if let Some(tel) = chunk_tel {
                    child.insert(tel);
                }
                if params.lod_distance.is_finite() && params.lod_distance > 0.0 {
                    child.insert(LodDistanceCull {
                        slot: params.slot,
                        max_distance: params.lod_distance,
                    });
                }
                if !params.cast_shadows {
                    child.insert(NotShadowCaster);
                }
                if !params.receive_shadows {
                    child.insert(NotShadowReceiver);
                }
                if params.alpha_index != 0 {
                    child.insert(AlphaIndexSortOrder(params.alpha_index));
                }
                if let Some(up) = params.pbr_ext {
                    child.insert(up.clone());
                }
            }
            return;
        }
    }

    for inst in params.instances {
        let tf = instance_transform(inst);
        let inst_neg = (tf.scale.x * tf.scale.y * tf.scale.z) < 0.0;
        let flipped = inst_neg ^ params.root_negative_det;
        let mat_handle = if flipped {
            resolve_flipped_material(&params.material, &mut flipped_material, materials)
        } else {
            params.material.clone()
        };
        let mut child = commands.spawn((
            Mesh3d(params.mesh.clone()),
            MeshMaterial3d(mat_handle),
            tf,
            Visibility::Inherited,
            rl.clone(),
            TwinSceneEntity {
                slot: params.slot,
                layer_id: params.node_id.to_owned(),
                is_root: false,
            },
            InstancedDrawBatchKey {
                slot: params.slot,
                root_id: params.node_id.to_owned(),
                flipped,
            },
            ClipLeafTarget {
                slot: params.slot,
                node_id: params.node_id.to_owned(),
            },
            ChildOf(params.root),
        ));
        if params.lod_distance.is_finite() && params.lod_distance > 0.0 {
            child.insert(LodDistanceCull {
                slot: params.slot,
                max_distance: params.lod_distance,
            });
        }
        if !params.cast_shadows {
            child.insert(NotShadowCaster);
        }
        if !params.receive_shadows {
            child.insert(NotShadowReceiver);
        }
        if let Some(aabb) = params.mesh_aabb {
            child.insert(aabb);
        }
        if let Some(tel) = params.mesh_telemetry {
            child.insert(tel);
        }
        if params.alpha_index != 0 {
            child.insert(AlphaIndexSortOrder(params.alpha_index));
        }
        if let Some(up) = params.pbr_ext {
            child.insert(up.clone());
        }
    }
}

fn inst_prop_str<'a>(node: &'a TwinSceneNode, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(TwinPropValue::Str(s)) = node.extra_props.get(*key) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn inst_prop_bool(node: &TwinSceneNode, keys: &[&str], default_val: bool) -> bool {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                TwinPropValue::Bool(b) => return *b,
                TwinPropValue::Int(i) => return *i != 0,
                TwinPropValue::Str(s) => {
                    let lc = s.trim().to_ascii_lowercase();
                    if matches!(lc.as_str(), "true" | "1") {
                        return true;
                    }
                    if matches!(lc.as_str(), "false" | "0") {
                        return false;
                    }
                }
                _ => {}
            }
        }
    }
    default_val
}

fn node_has_gltf_ancestor(node: &TwinSceneNode, doc: &TwinSceneDocument) -> bool {
    if inst_prop_bool(node, &["gltfSubMesh"], false)
        || inst_prop_str(node, &["gltfRootId"]).is_some()
    {
        return true;
    }
    let mut cur_parent = node.parent_id.as_deref();
    let mut guard = 0_usize;
    while let Some(pid) = cur_parent {
        if guard >= 16 || pid.is_empty() {
            break;
        }
        let Some(pnode) = doc.nodes.iter().find(|n| n.id == pid) else {
            break;
        };
        if pnode.kind == TwinNodeKind::GltfModel {
            return true;
        }
        cur_parent = pnode.parent_id.as_deref();
        guard += 1;
    }
    false
}

fn build_thin_instance_primitive_mesh(node: &TwinSceneNode, doc: &TwinSceneDocument) -> Mesh {
    let raw_shape = inst_prop_str(node, &["shape", "primitiveShape", "meshShape"]).or_else(|| {
        let group_id = inst_prop_str(node, &["sourceMeshGroupId"])?;
        doc.nodes
            .iter()
            .filter(|n| n.parent_id.as_deref() == Some(group_id))
            .find_map(|sib| inst_prop_str(sib, &["shape", "primitiveShape", "meshShape"]))
    });
    match raw_shape
        .unwrap_or("box")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "sphere" | "ball" => Mesh::from(Sphere::new(0.5)),
        "cylinder" => Mesh::from(Cylinder::new(0.5, 1.0)),
        "cone" => Mesh::from(Cone::new(0.5, 1.0)),
        "plane" | "ground" => Plane3d::default().mesh().size(1.0, 1.0).build(),
        "torus" => Mesh::from(Torus::new(0.3, 0.5)),
        "capsule" => Mesh::from(Capsule3d::new(0.25, 0.5)),
        _ => Mesh::from(Cuboid::from_size(Vec3::ONE)),
    }
}

/// Spawns a `TwinNodeKind::InstancedMesh` root entity and resolves or queues shared mesh batching.
pub fn spawn_instanced_mesh_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let (mut source_model_url, mut instances, lod_distance) = match &ctx.node.payload {
        Some(TwinNodePayload::InstancedMesh {
            source_model_url,
            instances,
            lod_distance,
        }) => (
            source_model_url.trim().to_owned(),
            instances.clone(),
            *lod_distance,
        ),
        _ => (String::new(), Vec::new(), 0.0),
    };
    if source_model_url.is_empty()
        && let Some(fallback_url) =
            inst_prop_str(ctx.node, &["sourceModelUrl", "modelUrl", "gltfUrl"])
    {
        source_model_url = fallback_url.to_owned();
    }
    let is_thin_instance = inst_prop_str(ctx.node, &["kitPieceType", "pieceType"])
        .is_some_and(|k| k.eq_ignore_ascii_case("thin-instance"))
        || ctx.node.extra_props.contains_key("sourceMeshGroupId");
    if instances.is_empty() && is_thin_instance {
        instances.push(TwinTransform3d {
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
        });
    }

    let local_scale = sanitized_node_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = local_scale;
    let mut world_transform = ctx.world_transform;
    world_transform.scale *= local_scale;

    let mat_input = MaterialResolveInput {
        node: ctx.node,
        material_map: ctx.material_map,
        is_night: ctx.is_night,
        weather_mods: ctx.weather_mods,
        selected: ctx.selected,
        hovered: ctx.hovered,
        binary_hub: ctx.binary_hub,
    };
    let base_material = resolve_node_material(&mat_input, ctx.materials);
    let override_material = ctx
        .node
        .material_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .is_some_and(|id| ctx.material_map.contains_key(id));
    let pbr_ext_upgrade = build_pending_pbr_ext_upgrade(ctx.slot, &mat_input, &[]);

    let cast_shadows = !should_suppress_shadow_casting(ctx.node);
    let receive_shadows = ctx.node.receive_shadows;

    let mut ecmd = ctx.commands.spawn((
        local_transform,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    let billboard = resolve_billboard_mode(ctx.node, TwinFaceCameraMode::None);
    if billboard != TwinFaceCameraMode::None {
        ecmd.insert(BillboardMode {
            slot: ctx.slot,
            mode: billboard,
        });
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
    let alpha_index = resolve_node_alpha_index(ctx.node, 0);
    if alpha_index != 0 {
        ecmd.insert(AlphaIndexSortOrder(alpha_index));
    }
    attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let root = ecmd.id();

    let root_negative_det =
        (world_transform.scale.x * world_transform.scale.y * world_transform.scale.z) < 0.0;

    let has_gltf_anc = node_has_gltf_ancestor(ctx.node, ctx.twin_doc);
    let is_gltf_submesh_proxy = inst_prop_bool(ctx.node, &["gltfSubMesh"], false)
        && !inst_prop_bool(ctx.node, &["userLinkedInstance"], false)
        && source_model_url.is_empty();
    let target_mesh_name = inst_prop_str(ctx.node, &["gltfMeshName", "sourceMeshName"])
        .unwrap_or(&ctx.node.name)
        .to_owned();

    if is_gltf_submesh_proxy {
        // Auto-expanded GLTF shared-mesh sub-node metadata proxies already render inside their
        // ancestor `GltfModel` `SceneRoot`; do NOT clone/duplicate a second `Mesh3d` on top.
        ctx.visual_registry
            .register_root(ctx.slot, &ctx.node.id, root);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, base_material);
        let (center, size) = compute_instances_bounds(&world_transform, &instances);
        ctx.visual_registry.set_world_bounds(
            ctx.slot,
            &ctx.node.id,
            NodeWorldBounds { center, size },
        );
        return;
    }

    let release_cpu_mesh = ctx
        .visual_registry
        .slot_interaction(ctx.slot)
        .is_some_and(|snap| !snap.is_editor)
        && ctx.twin_doc.scene_settings.viewport_shading != TwinViewportShading::Wireframe;
    let mut resolved = false;
    if source_model_url.is_empty()
        && (ctx.parent_entity.is_none() || (is_thin_instance && !has_gltf_anc))
    {
        if !instances.is_empty() {
            let built_prim = build_thin_instance_primitive_mesh(ctx.node, ctx.twin_doc);
            let mesh_aabb = built_prim.get_aabb();
            let mesh_telemetry = GpuOnlyMeshTelemetry::from_mesh(&built_prim);
            let prim_mesh = ctx.meshes.add(built_prim);
            spawn_instance_children(
                ctx.commands,
                ctx.meshes,
                ctx.materials,
                InstanceBatchParams {
                    root,
                    slot: ctx.slot,
                    node_id: &ctx.node.id,
                    mesh: prim_mesh,
                    mesh_aabb,
                    mesh_telemetry,
                    material: base_material.clone(),
                    root_negative_det,
                    instances: &instances,
                    lod_distance,
                    cast_shadows,
                    receive_shadows,
                    release_cpu_mesh,
                    alpha_index,
                    pbr_ext: pbr_ext_upgrade.as_ref(),
                },
            );
        }
        resolved = true;
    }

    let mut root_cmds = ctx.commands.entity(root);
    root_cmds.insert(PendingInstancedMesh {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        node_name: target_mesh_name,
        source_model_url,
        instances: instances.clone(),
        lod_distance,
        base_material: base_material.clone(),
        override_material,
        root_negative_det,
        cast_shadows,
        receive_shadows,
        release_cpu_mesh,
        resolved,
        failed: false,
    });
    if !resolved && let Some(up) = pbr_ext_upgrade {
        root_cmds.insert(up);
    }

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, root);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, base_material);

    let (center, size) = compute_instances_bounds(&world_transform, &instances);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, NodeWorldBounds { center, size });
}

fn compute_instances_bounds(
    world_transform: &Transform,
    instances: &[TwinTransform3d],
) -> ([f32; 3], [f32; 3]) {
    if instances.is_empty() {
        return (world_transform.translation.into(), [1.0, 1.0, 1.0]);
    }
    let mut min_pt = Vec3::splat(f32::INFINITY);
    let mut max_pt = Vec3::splat(f32::NEG_INFINITY);
    for inst in instances {
        let p = world_transform.transform_point(Vec3::from_array(inst.position));
        let half = Vec3::from_array(inst.scale).abs() * 0.5;
        if p.is_finite() {
            min_pt = min_pt.min(p - half);
            max_pt = max_pt.max(p + half);
        }
    }
    if min_pt.x.is_finite() {
        let c = (min_pt + max_pt) * 0.5;
        let s = (max_pt - min_pt).max(Vec3::splat(0.2));
        (c.into(), s.into())
    } else {
        (world_transform.translation.into(), [1.0, 1.0, 1.0])
    }
}

fn strip_primitive_suffix(name: &str) -> &str {
    if let Some((prefix, suffix)) = name.rsplit_once("_primitive")
        && suffix.chars().all(|c| c.is_ascii_digit())
    {
        return prefix;
    }
    name
}

type SlotMeshQuery<'w, 's> = Query<
    'w,
    's,
    (
        &'static TwinSceneEntity,
        &'static Mesh3d,
        Option<&'static MeshMaterial3d<StandardMaterial>>,
        Option<&'static GltfMeshName>,
        Option<&'static Name>,
    ),
>;

/// Resolves pending `InstancedMesh` nodes from `BinaryAssetHub`, `ModelsMeshCache`, or ancestor GLTF sub-meshes.
#[allow(clippy::too_many_arguments)]
pub fn poll_pending_instanced_meshes(
    mut commands: Commands,
    mut binary_hub: Option<ResMut<BinaryAssetHub>>,
    gltf_assets: Option<Res<Assets<Gltf>>>,
    gltf_meshes: Option<Res<Assets<GltfMesh>>>,
    mut mesh_cache: ResMut<ModelsMeshCache>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut pending_q: Query<(
        Entity,
        &mut PendingInstancedMesh,
        Option<&PendingPbrExtUpgrade>,
        Option<&AlphaIndexSortOrder>,
    )>,
    pending_gltfs_q: Query<&PendingGltfModel>,
    parent_q: Query<&ChildOf>,
    children_q: Query<&Children>,
    slot_meshes_q: SlotMeshQuery<'_, '_>,
) {
    for (root, mut pending, pbr_ext, root_alpha) in &mut pending_q {
        let alpha_index = root_alpha.map_or(0, |a| a.0);
        if pending.resolved || pending.failed {
            continue;
        }
        if pending.instances.is_empty() {
            pending.resolved = true;
            continue;
        }

        if !pending.source_model_url.is_empty() {
            if binary_hub
                .as_deref()
                .is_some_and(|hub| hub.is_failed(&pending.source_model_url))
            {
                pending.failed = true;
                continue;
            }
            let decoded_geometry = if let Some(bytes) = binary_hub
                .as_deref()
                .and_then(|hub| hub.get_geometry_blob(&pending.source_model_url))
            {
                match mesh_cache.get_or_decode(&pending.source_model_url, bytes, &mut meshes) {
                    Ok(entry) => {
                        if let Some(hub) = binary_hub.as_deref_mut() {
                            hub.evict_geometry_blob(&pending.source_model_url);
                        }
                        Some(Ok(entry))
                    }
                    Err(err) => {
                        if let Some(hub) = binary_hub.as_deref_mut() {
                            hub.evict_geometry_blob(&pending.source_model_url);
                            hub.mark_failed(&pending.source_model_url);
                        }
                        Some(Err(err))
                    }
                }
            } else {
                mesh_cache.get(&pending.source_model_url).cloned().map(Ok)
            };

            if let Some(result) = decoded_geometry {
                match result {
                    Ok(entry) => {
                        let mat = if entry.is_point_splat {
                            materials.add(StandardMaterial {
                                base_color: Color::WHITE,
                                unlit: true,
                                cull_mode: None,
                                alpha_mode: AlphaMode::Blend,
                                ..default()
                            })
                        } else {
                            pending.base_material.clone()
                        };
                        spawn_instance_children(
                            &mut commands,
                            &mut meshes,
                            &mut materials,
                            InstanceBatchParams {
                                root,
                                slot: pending.slot,
                                node_id: &pending.node_id,
                                mesh: entry.mesh,
                                mesh_aabb: entry.aabb,
                                mesh_telemetry: entry.telemetry,
                                material: mat,
                                root_negative_det: pending.root_negative_det,
                                instances: &pending.instances,
                                lod_distance: pending.lod_distance,
                                cast_shadows: pending.cast_shadows,
                                receive_shadows: pending.receive_shadows,
                                release_cpu_mesh: pending.release_cpu_mesh,
                                alpha_index,
                                pbr_ext: (!entry.is_point_splat).then_some(pbr_ext).flatten(),
                            },
                        );
                        commands.entity(root).remove::<PendingPbrExtUpgrade>();
                        pending.resolved = true;
                    }
                    Err(_err) => {
                        pending.failed = true;
                    }
                }
                continue;
            }

            if let Some(hub) = binary_hub.as_deref()
                && let Some(gltf_h) = hub.resolve_gltf(&pending.source_model_url)
                && let Some(gltfs) = gltf_assets.as_deref()
                && let Some(gltf) = gltfs.get(gltf_h)
                && let Some(gmeshes) = gltf_meshes.as_deref()
                && let Some(first_mesh_h) = gltf.meshes.first()
                && let Some(gmesh) = gmeshes.get(first_mesh_h)
                && let Some(prim) = gmesh.primitives.first()
            {
                let (mesh_aabb, mesh_telemetry) =
                    meshes.get(&prim.mesh).map_or((None, None), |m| {
                        (m.get_aabb(), GpuOnlyMeshTelemetry::from_mesh(m))
                    });
                spawn_instance_children(
                    &mut commands,
                    &mut meshes,
                    &mut materials,
                    InstanceBatchParams {
                        root,
                        slot: pending.slot,
                        node_id: &pending.node_id,
                        mesh: prim.mesh.clone(),
                        mesh_aabb,
                        mesh_telemetry,
                        material: pending.base_material.clone(),
                        root_negative_det: pending.root_negative_det,
                        instances: &pending.instances,
                        lod_distance: pending.lod_distance,
                        cast_shadows: pending.cast_shadows,
                        receive_shadows: pending.receive_shadows,
                        release_cpu_mesh: pending.release_cpu_mesh,
                        alpha_index,
                        pbr_ext,
                    },
                );
                commands.entity(root).remove::<PendingPbrExtUpgrade>();
                pending.resolved = true;
            }
            continue;
        }

        // Empty `source_model_url` (template `thin-instance` inside a GLTF transform tree):
        // walk up ancestors and inspect descendant `Mesh3d`s matching `node_name`.
        let wanted_base = strip_primitive_suffix(&pending.node_name);
        let mut cursor = root;
        let mut matched: Option<(Handle<Mesh>, Handle<StandardMaterial>)> = None;
        let mut waiting_for_ancestor_gltf = false;

        for _ in 0..8 {
            let Ok(child_of) = parent_q.get(cursor) else {
                break;
            };
            let ancestor = child_of.parent();
            if let Ok(pending_gltf) = pending_gltfs_q.get(ancestor)
                && !pending_gltf.instantiated
                && !pending_gltf.failed
            {
                waiting_for_ancestor_gltf = true;
            }
            for desc in children_q.iter_descendants(ancestor) {
                let Ok((marker, mesh3d, mat3d, gname, name)) = slot_meshes_q.get(desc) else {
                    continue;
                };
                if marker.slot != pending.slot {
                    continue;
                }
                let actual = gname
                    .map(|n| n.0.as_str())
                    .or_else(|| name.map(Name::as_str))
                    .unwrap_or("");
                if !wanted_base.is_empty()
                    && (actual == pending.node_name
                        || actual == wanted_base
                        || actual.contains(wanted_base))
                {
                    let mat = if pending.override_material {
                        pending.base_material.clone()
                    } else {
                        mat3d
                            .map(|m| m.0.clone())
                            .unwrap_or_else(|| pending.base_material.clone())
                    };
                    matched = Some((mesh3d.0.clone(), mat));
                    break;
                }
            }
            if matched.is_some() {
                break;
            }
            cursor = ancestor;
        }

        // Also search slot-wide GLTF roots & mesh descendants (e.g. when `createLinkedMeshInstance`
        // wraps a GLTF submesh under a sibling `source-mesh-group` container).
        if matched.is_none() {
            for pending_gltf in &pending_gltfs_q {
                if pending_gltf.slot == pending.slot
                    && !pending_gltf.instantiated
                    && !pending_gltf.failed
                {
                    waiting_for_ancestor_gltf = true;
                }
            }
            if !wanted_base.is_empty() {
                for (marker, mesh3d, mat3d, gname, name) in &slot_meshes_q {
                    if marker.slot != pending.slot || marker.layer_id == pending.node_id {
                        continue;
                    }
                    let actual = gname
                        .map(|n| n.0.as_str())
                        .or_else(|| name.map(Name::as_str))
                        .unwrap_or("");
                    if !actual.is_empty()
                        && (actual == pending.node_name
                            || actual == wanted_base
                            || actual.contains(wanted_base))
                    {
                        let mat = if pending.override_material {
                            pending.base_material.clone()
                        } else {
                            mat3d
                                .map(|m| m.0.clone())
                                .unwrap_or_else(|| pending.base_material.clone())
                        };
                        matched = Some((mesh3d.0.clone(), mat));
                        break;
                    }
                }
            }
        }

        if let Some((mesh_h, mat_h)) = matched {
            let (mesh_aabb, mesh_telemetry) = meshes.get(&mesh_h).map_or((None, None), |m| {
                (m.get_aabb(), GpuOnlyMeshTelemetry::from_mesh(m))
            });
            spawn_instance_children(
                &mut commands,
                &mut meshes,
                &mut materials,
                InstanceBatchParams {
                    root,
                    slot: pending.slot,
                    node_id: &pending.node_id,
                    mesh: mesh_h,
                    mesh_aabb,
                    mesh_telemetry,
                    material: mat_h,
                    root_negative_det: pending.root_negative_det,
                    instances: &pending.instances,
                    lod_distance: pending.lod_distance,
                    cast_shadows: pending.cast_shadows,
                    receive_shadows: pending.receive_shadows,
                    release_cpu_mesh: pending.release_cpu_mesh,
                    alpha_index,
                    pbr_ext,
                },
            );
            commands.entity(root).remove::<PendingPbrExtUpgrade>();
            pending.resolved = true;
        } else if !waiting_for_ancestor_gltf {
            let cuboid_mesh = Mesh::from(Cuboid::from_size(Vec3::ONE));
            let mesh_aabb = cuboid_mesh.get_aabb();
            let mesh_telemetry = GpuOnlyMeshTelemetry::from_mesh(&cuboid_mesh);
            let unit_mesh = meshes.add(cuboid_mesh);
            let base_mat = pending.base_material.clone();
            spawn_instance_children(
                &mut commands,
                &mut meshes,
                &mut materials,
                InstanceBatchParams {
                    root,
                    slot: pending.slot,
                    node_id: &pending.node_id,
                    mesh: unit_mesh,
                    mesh_aabb,
                    mesh_telemetry,
                    material: base_mat,
                    root_negative_det: pending.root_negative_det,
                    instances: &pending.instances,
                    lod_distance: pending.lod_distance,
                    cast_shadows: pending.cast_shadows,
                    receive_shadows: pending.receive_shadows,
                    release_cpu_mesh: pending.release_cpu_mesh,
                    alpha_index,
                    pbr_ext,
                },
            );
            commands.entity(root).remove::<PendingPbrExtUpgrade>();
            pending.resolved = true;
        }
    }
}

/// Toggles [`LodDistanceCull`] instance visibility against active slot camera distances.
pub fn update_lod_distance_culling(
    cameras: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut instances: Query<(&LodDistanceCull, &GlobalTransform, &mut Visibility), Without<Camera3d>>,
) {
    if instances.is_empty() {
        return;
    }
    let mut active_slots = HashSet::new();
    for (lod, _, _) in &instances {
        active_slots.insert(lod.slot);
    }
    let mut cam_pos_by_slot: HashMap<usize, Vec3> = HashMap::new();
    for (cam, gt, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        if let Some(rl) = layers {
            for &slot in &active_slots {
                if rl.intersects(&RenderLayers::layer(slot)) {
                    cam_pos_by_slot.insert(slot, gt.translation());
                }
            }
        } else if active_slots.len() == 1
            && let Some(&slot) = active_slots.iter().next()
        {
            cam_pos_by_slot.insert(slot, gt.translation());
        }
    }

    for (lod, gt, mut vis) in &mut instances {
        let Some(&cam_pos) = cam_pos_by_slot.get(&lod.slot) else {
            continue;
        };
        let dist = gt.translation().distance(cam_pos);
        let desired = if dist > lod.max_distance {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };
        if *vis != desired {
            *vis = desired;
        }
    }
}

/// Builds a Bevy [`Mesh`] for a [`TwinLineKind`] (`Solid`, `Dashed`, or `SegmentGroup`).
#[must_use]
pub fn build_parametric_line_mesh(
    line_kind: TwinLineKind,
    points: &[[f32; 3]],
    segments: &[TwinLineSegment],
    width: f32,
    dash_size: f32,
    gap_size: f32,
) -> Mesh {
    let mut raw_segs: Vec<(Vec3, Vec3)> = Vec::new();
    match line_kind {
        TwinLineKind::SegmentGroup => {
            for seg in segments {
                let a = Vec3::from_array(seg.start);
                let b = Vec3::from_array(seg.end);
                if a.is_finite() && b.is_finite() && a.distance_squared(b) > 1e-8 {
                    raw_segs.push((a, b));
                }
            }
        }
        TwinLineKind::Solid | TwinLineKind::Dashed => {
            for pair in points.windows(2) {
                let a = Vec3::from_array(pair[0]);
                let b = Vec3::from_array(pair[1]);
                if a.is_finite() && b.is_finite() && a.distance_squared(b) > 1e-8 {
                    raw_segs.push((a, b));
                }
            }
        }
    }

    let final_segs: Vec<(Vec3, Vec3)> = if line_kind == TwinLineKind::Dashed {
        let dash = if dash_size.is_finite() {
            dash_size.max(0.05)
        } else {
            0.5
        };
        let gap = if gap_size.is_finite() {
            gap_size.max(0.05)
        } else {
            0.25
        };
        let period = dash + gap;
        let mut out = Vec::new();
        for (a, b) in raw_segs {
            let len = a.distance(b);
            let dir = (b - a) / len;
            let mut cursor = 0.0_f32;
            while cursor < len {
                let end = (cursor + dash).min(len);
                if end - cursor > 1e-4 {
                    out.push((a + dir * cursor, a + dir * end));
                }
                cursor += period;
            }
        }
        out
    } else {
        raw_segs
    };

    if final_segs.is_empty() {
        let mut mesh = Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default());
        mesh.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![[0.0_f32, 0.0, 0.0], [0.0, 0.0, 0.0]],
        );
        mesh.insert_indices(Indices::U32(vec![0, 1]));
        return mesh;
    }

    let line_w = if width.is_finite() {
        width.max(0.5)
    } else {
        1.0
    };
    if line_w <= 1.5 {
        let mut positions = Vec::with_capacity(final_segs.len() * 2);
        let mut indices = Vec::with_capacity(final_segs.len() * 2);
        for (a, b) in final_segs {
            let base = positions.len() as u32;
            positions.push(a.to_array());
            positions.push(b.to_array());
            indices.push(base);
            indices.push(base + 1);
        }
        let mut mesh = Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default());
        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
        mesh.insert_indices(Indices::U32(indices));
        return mesh;
    }

    // Thick lines (> 1.5) emit crossed 3D ribbons so thickness is visible on WebGPU & WebGL2.
    let half_w = (line_w * 0.025).clamp(0.02, 2.0);
    let mut positions = Vec::with_capacity(final_segs.len() * 8);
    let mut normals = Vec::with_capacity(final_segs.len() * 8);
    let mut uvs = Vec::with_capacity(final_segs.len() * 8);
    let mut indices = Vec::with_capacity(final_segs.len() * 12);

    for (a, b) in final_segs {
        let dir = (b - a).normalize_or_zero();
        let ref_up = if dir.dot(Vec3::Y).abs() > 0.95 {
            Vec3::X
        } else {
            Vec3::Y
        };
        let side = dir.cross(ref_up).normalize_or_zero() * half_w;
        let up = side.cross(dir).normalize_or_zero() * half_w;

        for (offset, n_vec) in [
            (side, up.normalize_or_zero()),
            (up, side.normalize_or_zero()),
        ] {
            let base = positions.len() as u32;
            positions.push((a - offset).to_array());
            positions.push((a + offset).to_array());
            positions.push((b + offset).to_array());
            positions.push((b - offset).to_array());
            for _ in 0..4 {
                normals.push(n_vec.to_array());
            }
            uvs.extend_from_slice(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]);
            indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Spawns a `TwinNodeKind::ParametricLine` entity (`Solid`, `Dashed`, or `SegmentGroup`).
pub fn spawn_parametric_line_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let (line_kind, points, segments, color_hex, width, dash_size, gap_size) =
        match &ctx.node.payload {
            Some(TwinNodePayload::ParametricLine {
                line_kind,
                points,
                segments,
                color,
                width,
                dash_size,
                gap_size,
            }) => (
                *line_kind,
                points.as_slice(),
                segments.as_slice(),
                color.as_str(),
                *width,
                *dash_size,
                *gap_size,
            ),
            _ => (
                TwinLineKind::Solid,
                &[][..],
                &[][..],
                "#38bdf8",
                1.0,
                0.5,
                0.25,
            ),
        };

    let mesh = build_parametric_line_mesh(line_kind, points, segments, width, dash_size, gap_size);
    let aabb = mesh.get_aabb();
    let mesh_h = ctx.meshes.add(mesh);

    let mut base_col = parse_hex_color(color_hex).unwrap_or(Color::srgb(0.22, 0.74, 0.97));
    let alpha = (base_col.alpha() * ctx.node.opacity).clamp(0.0, 1.0);
    base_col.set_alpha(alpha);

    let mat = ctx.materials.add(StandardMaterial {
        base_color: base_col,
        unlit: true,
        cull_mode: None,
        alpha_mode: if alpha < 0.99 {
            AlphaMode::Blend
        } else {
            AlphaMode::Opaque
        },
        ..default()
    });

    let local_scale = sanitized_node_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = local_scale;
    let mut world_transform = ctx.world_transform;
    world_transform.scale *= local_scale;

    let is_authoring_hidden =
        crate::models::primitives::extra_prop_bool(ctx.node, "surfaceAuthoringHidden")
            == Some(true);
    let visibility = if is_authoring_hidden || !ctx.node.visible {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_h),
        MeshMaterial3d(mat.clone()),
        local_transform,
        visibility,
        ctx.render_layer.clone(),
        NotShadowCaster,
        NotShadowReceiver,
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }

    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat);

    let (center, size) = if let Some(b) = aabb {
        let wc = world_transform.transform_point(Vec3::from(b.center));
        let half = Vec3::from(b.half_extents) * world_transform.scale.abs();
        (
            wc.into(),
            [
                (half.x * 2.0).max(0.1),
                (half.y * 2.0).max(0.1),
                (half.z * 2.0).max(0.1),
            ],
        )
    } else {
        (world_transform.translation.into(), [0.5, 0.5, 0.5])
    };
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, NodeWorldBounds { center, size });
}

#[cfg(test)]
mod tests {
    use super::{
        LodDistanceCull, PendingInstancedMesh, build_parametric_line_mesh,
        poll_pending_instanced_meshes, update_lod_distance_culling,
    };
    use crate::{asset_hub::BinaryAssetHub, models::mesh_formats::ModelsMeshCache};
    use bevy::{camera::visibility::RenderLayers, mesh::PrimitiveTopology, prelude::*};
    use digitaltwin_scene::{TwinLineKind, TwinLineSegment, TwinTransform3d};
    use std::collections::HashMap;

    #[test]
    fn parametric_lines_build_solid_dashed_and_segment_group_meshes() {
        let solid = build_parametric_line_mesh(
            TwinLineKind::Solid,
            &[[0.0, 0.0, 0.0], [4.0, 0.0, 0.0]],
            &[],
            1.0,
            0.5,
            0.25,
        );
        assert_eq!(solid.primitive_topology(), PrimitiveTopology::LineList);
        assert_eq!(solid.count_vertices(), 2);

        let dashed = build_parametric_line_mesh(
            TwinLineKind::Dashed,
            &[[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
            &[],
            1.0,
            1.0,
            1.0,
        );
        assert_eq!(dashed.primitive_topology(), PrimitiveTopology::LineList);
        assert_eq!(dashed.count_vertices(), 10, "5 dashes * 2 verts = 10");

        let segs = build_parametric_line_mesh(
            TwinLineKind::SegmentGroup,
            &[],
            &[
                TwinLineSegment {
                    start: [0.0, 0.0, 0.0],
                    end: [2.0, 0.0, 0.0],
                },
                TwinLineSegment {
                    start: [0.0, 1.0, 0.0],
                    end: [0.0, 3.0, 0.0],
                },
            ],
            4.0,
            0.5,
            0.25,
        );
        assert_eq!(segs.primitive_topology(), PrimitiveTopology::TriangleList);
        assert_eq!(
            segs.count_vertices(),
            16,
            "2 segments * 2 crossed quads * 4 verts"
        );
    }

    #[test]
    fn instanced_mesh_batches_shared_handle_and_culls_by_lod_distance() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<ModelsMeshCache>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.add_systems(
            Update,
            (poll_pending_instanced_meshes, update_lod_distance_culling).chain(),
        );

        let obj_bytes = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n".to_vec();
        let mut pending_map = HashMap::new();
        pending_map.insert(
            "/api/project-assets/crate.obj".to_owned(),
            ("model/obj".to_owned(), obj_bytes),
        );
        let mut imgs = Assets::<Image>::default();
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(&mut pending_map, &HashMap::new(), None, &mut imgs);

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        app.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            GlobalTransform::from_translation(Vec3::ZERO),
            RenderLayers::layer(0),
        ));

        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingInstancedMesh {
                    slot: 0,
                    node_id: "inst-1".to_owned(),
                    node_name: "Crates".to_owned(),
                    source_model_url: "/api/project-assets/crate.obj".to_owned(),
                    instances: vec![
                        TwinTransform3d {
                            position: [2.0, 0.0, 0.0],
                            ..TwinTransform3d::default()
                        },
                        TwinTransform3d {
                            position: [200.0, 0.0, 0.0],
                            ..TwinTransform3d::default()
                        },
                    ],
                    lod_distance: 50.0,
                    base_material: base_mat,
                    override_material: false,
                    root_negative_det: false,
                    cast_shadows: true,
                    receive_shadows: true,
                    release_cpu_mesh: false,
                    resolved: false,
                    failed: false,
                },
            ))
            .id();

        app.update();
        // Propagate GlobalTransform for second tick LOD check
        app.update();

        let children = app
            .world()
            .entity(root)
            .get::<Children>()
            .expect("2 instance children");
        assert_eq!(children.len(), 2);

        let mut mesh_ids = Vec::new();
        let mut vis_list = Vec::new();
        for c in children.iter() {
            let ent = app.world().entity(c);
            mesh_ids.push(ent.get::<Mesh3d>().expect("mesh").0.id());
            assert!(ent.get::<LodDistanceCull>().is_some());
            vis_list.push(*ent.get::<Visibility>().expect("vis"));
        }
        assert_eq!(
            mesh_ids[0], mesh_ids[1],
            "instances must share exact Handle<Mesh>"
        );
        assert_eq!(vis_list[0], Visibility::Inherited);
        assert_eq!(vis_list[1], Visibility::Hidden);
    }

    #[test]
    fn instanced_mesh_decodes_extensionless_model_obj_and_flips_cull_mode_on_mirrored_instances() {
        use bevy::render::render_resource::Face;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<ModelsMeshCache>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.add_systems(Update, poll_pending_instanced_meshes);

        let asset_url = "/api/project-assets/deadbeef1234/model/obj";
        let obj_bytes = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n".to_vec();
        let mut pending_map = HashMap::new();
        pending_map.insert(asset_url.to_owned(), ("model/obj".to_owned(), obj_bytes));
        let mut imgs = Assets::<Image>::default();
        app.world_mut()
            .resource_mut::<BinaryAssetHub>()
            .ingest_pending_assets(&mut pending_map, &HashMap::new(), None, &mut imgs);

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                cull_mode: Some(Face::Back),
                ..default()
            });

        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingInstancedMesh {
                    slot: 0,
                    node_id: "inst-mirror".to_owned(),
                    node_name: "Mirrored".to_owned(),
                    source_model_url: asset_url.to_owned(),
                    instances: vec![
                        TwinTransform3d {
                            scale: [1.0, 1.0, 1.0],
                            ..TwinTransform3d::default()
                        },
                        TwinTransform3d {
                            scale: [-1.0, 1.0, 1.0],
                            ..TwinTransform3d::default()
                        },
                    ],
                    lod_distance: 0.0,
                    base_material: base_mat,
                    override_material: false,
                    root_negative_det: false,
                    cast_shadows: true,
                    receive_shadows: true,
                    release_cpu_mesh: false,
                    resolved: false,
                    failed: false,
                },
            ))
            .id();

        app.update();

        let children = app
            .world()
            .entity(root)
            .get::<Children>()
            .expect("2 instance children");
        assert_eq!(children.len(), 2);

        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let mut culls = Vec::new();
        for c in children.iter() {
            let mh = &app
                .world()
                .entity(c)
                .get::<MeshMaterial3d<StandardMaterial>>()
                .expect("mat")
                .0;
            culls.push(mats.get(mh).expect("material").cull_mode);
        }
        assert_eq!(culls, vec![Some(Face::Back), Some(Face::Front)]);
    }

    #[test]
    fn instanced_mesh_empty_url_falls_back_to_unit_cuboid_and_chunk_merges_5000_instances() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<ModelsMeshCache>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.add_systems(Update, poll_pending_instanced_meshes);

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let instances: Vec<TwinTransform3d> = (0..5_000)
            .map(|idx| TwinTransform3d {
                position: [(idx % 100) as f32 * 1.2, 0.5, (idx / 100) as f32 * 1.2],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
            })
            .collect();

        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingInstancedMesh {
                    slot: 0,
                    node_id: "ti-5k".to_owned(),
                    node_name: "5000实例".to_owned(),
                    source_model_url: String::new(),
                    instances,
                    lod_distance: 0.0,
                    base_material: base_mat,
                    override_material: false,
                    root_negative_det: false,
                    cast_shadows: true,
                    receive_shadows: true,
                    release_cpu_mesh: false,
                    resolved: false,
                    failed: false,
                },
            ))
            .id();

        app.update();

        let pending = app
            .world()
            .entity(root)
            .get::<PendingInstancedMesh>()
            .expect("pending");
        assert!(pending.resolved, "empty URL standalone batch must resolve");

        let children = app
            .world()
            .entity(root)
            .get::<Children>()
            .expect("chunked mesh children");
        assert!(
            !children.is_empty() && children.len() <= 16,
            "expected 1..=16 chunk-merged mesh children, got {}",
            children.len()
        );

        let meshes = app.world().resource::<Assets<Mesh>>();
        let mut total_vertices = 0_usize;
        for c in children.iter() {
            let mesh_h = &app.world().entity(c).get::<Mesh3d>().expect("mesh3d").0;
            let mesh = meshes.get(mesh_h).expect("merged mesh asset");
            total_vertices += mesh.count_vertices();
        }
        assert_eq!(
            total_vertices,
            5_000 * 24,
            "5,000 unit cuboids * 24 vertices each must be preserved across chunks"
        );
    }

    #[test]
    fn instanced_mesh_empty_url_waits_for_pending_ancestor_gltf_before_fallback() {
        use crate::models::gltf_loader::PendingGltfModel;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<ModelsMeshCache>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.add_systems(Update, poll_pending_instanced_meshes);

        let base_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let gltf_parent = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                PendingGltfModel {
                    slot: 0,
                    node_id: "gltf-parent".to_owned(),
                    model_url: "/api/project-assets/test.glb".to_owned(),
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
                    fallback_material: base_mat.clone(),
                    sub_mesh_overrides: std::collections::HashMap::new(),
                },
            ))
            .id();

        let root = app
            .world_mut()
            .spawn((
                Transform::default(),
                GlobalTransform::default(),
                ChildOf(gltf_parent),
                PendingInstancedMesh {
                    slot: 0,
                    node_id: "ti-child".to_owned(),
                    node_name: "MissingMesh".to_owned(),
                    source_model_url: String::new(),
                    instances: vec![
                        TwinTransform3d::default(),
                        TwinTransform3d {
                            position: [3.0, 0.0, 0.0],
                            ..TwinTransform3d::default()
                        },
                    ],
                    lod_distance: 0.0,
                    base_material: base_mat,
                    override_material: false,
                    root_negative_det: false,
                    cast_shadows: true,
                    receive_shadows: true,
                    release_cpu_mesh: false,
                    resolved: false,
                    failed: false,
                },
            ))
            .id();

        app.update();
        assert!(
            !app.world()
                .entity(root)
                .get::<PendingInstancedMesh>()
                .expect("pending")
                .resolved,
            "must wait while ancestor PendingGltfModel is still loading"
        );

        app.world_mut()
            .entity_mut(gltf_parent)
            .get_mut::<PendingGltfModel>()
            .expect("parent")
            .failed = true;
        app.update();

        assert!(
            app.world()
                .entity(root)
                .get::<PendingInstancedMesh>()
                .expect("pending")
                .resolved,
            "must fall back to unit cuboid once ancestor GLTF stops pending"
        );
        let children = app
            .world()
            .entity(root)
            .get::<Children>()
            .expect("2 fallback children");
        assert_eq!(children.len(), 1 + 1);
    }

    #[test]
    fn thin_instance_with_empty_instances_spawns_visible_primitive_shape_under_source_mesh_group() {
        use super::*;
        use crate::env::SlotSurfaceModifiers;
        use crate::registry::NodeVisualRegistry;
        use std::collections::BTreeMap;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();

        let group_e = app.world_mut().spawn(Transform::IDENTITY).id();
        let group_node = TwinSceneNode {
            id: "src-grp".into(),
            name: "球体1 (源网格组)".into(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let mut src_props = BTreeMap::new();
        src_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("thin-instance".into()),
        );
        src_props.insert(
            "sourceMeshGroupId".into(),
            TwinPropValue::Str("src-grp".into()),
        );
        src_props.insert("shape".into(), TwinPropValue::Str("sphere".into()));
        let src_node = TwinSceneNode {
            id: "sphere-src".into(),
            name: "球体1".into(),
            parent_id: Some("src-grp".into()),
            kind: TwinNodeKind::InstancedMesh,
            payload: Some(TwinNodePayload::InstancedMesh {
                source_model_url: String::new(),
                instances: Vec::new(),
                lod_distance: 0.0,
            }),
            extra_props: src_props,
            ..TwinSceneNode::default()
        };
        let mut inst_props = BTreeMap::new();
        inst_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("thin-instance".into()),
        );
        inst_props.insert(
            "sourceMeshGroupId".into(),
            TwinPropValue::Str("src-grp".into()),
        );
        let inst_node = TwinSceneNode {
            id: "sphere-inst".into(),
            name: "球体1_实例".into(),
            parent_id: Some("src-grp".into()),
            kind: TwinNodeKind::InstancedMesh,
            position: [4.0, 0.0, 0.0],
            payload: Some(TwinNodePayload::InstancedMesh {
                source_model_url: String::new(),
                instances: Vec::new(),
                lod_distance: 0.0,
            }),
            extra_props: inst_props,
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![group_node, src_node, inst_node.clone()],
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
                            node: &inst_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: Some(group_e),
                            local_transform: Transform::from_xyz(4.0, 0.0, 0.0),
                            world_transform: Transform::from_xyz(4.0, 0.0, 0.0),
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
                        spawn_instanced_mesh_node(&mut ctx);
                    });
                });
            });
        app.world_mut().flush();

        let root_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "sphere-inst")
            .expect("registered thin-instance")
            .root_entity
            .expect("root entity");
        let children = app
            .world()
            .entity(root_e)
            .get::<Children>()
            .expect("thin-instance child mesh spawned synchronously");
        assert_eq!(children.len(), 1);
        let child_mesh_h = &app
            .world()
            .entity(children[0])
            .get::<Mesh3d>()
            .expect("mesh3d")
            .0;
        let mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(child_mesh_h)
            .expect("sphere mesh");
        assert!(
            mesh.count_vertices() > 24,
            "sibling sphere shape must build Sphere (>24 verts), not fallback 24-vert Cuboid"
        );
    }

    #[test]
    fn gltf_submesh_instanced_proxy_skips_duplicate_pending_mesh() {
        use super::*;
        use crate::env::SlotSurfaceModifiers;
        use crate::registry::NodeVisualRegistry;
        use std::collections::BTreeMap;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();

        let mut props = BTreeMap::new();
        props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("thin-instance".into()),
        );
        props.insert("gltfSubMesh".into(), TwinPropValue::Bool(true));
        props.insert("gltfRootId".into(), TwinPropValue::Str("gltf-root".into()));
        let proxy_node = TwinSceneNode {
            id: "proxy-inst".into(),
            name: "ZeroPartLeft".into(),
            parent_id: Some("src-grp".into()),
            kind: TwinNodeKind::InstancedMesh,
            payload: Some(TwinNodePayload::InstancedMesh {
                source_model_url: String::new(),
                instances: Vec::new(),
                lod_distance: 0.0,
            }),
            extra_props: props,
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![proxy_node.clone()],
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
                            node: &proxy_node,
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
                        spawn_instanced_mesh_node(&mut ctx);
                    });
                });
            });
        app.world_mut().flush();

        let root_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "proxy-inst")
            .and_then(|r| r.root_entity)
            .expect("proxy root registered");
        assert!(
            app.world()
                .entity(root_e)
                .get::<PendingInstancedMesh>()
                .is_none(),
            "auto-expanded gltfSubMesh proxy must not queue duplicate PendingInstancedMesh"
        );
        assert!(
            app.world().entity(root_e).get::<Children>().is_none(),
            "auto-expanded gltfSubMesh proxy must not spawn duplicate mesh children"
        );
    }
}
