//! Leaf-mesh clipping plane extension (`E5`) using `ExtendedMaterial<StandardMaterial, ClippingExtension>`.
//!
//! Enforces **E5**: clipping planes target ONLY `Primitive` and `GltfModel` leaf meshes,
//! never `TransformGroup` parent containers.

use bevy::{
    asset::uuid_handle,
    pbr::{ExtendedMaterial, MaterialExtension},
    platform::collections::HashMap,
    prelude::*,
    render::render_resource::AsBindGroup,
    shader::ShaderRef,
};
use digitaltwin_scene::{TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneNode};

use crate::{
    materials::pbr_ext::{PbrExtendedMaterial, PendingPbrExtUpgrade},
    node_props::{prop_bool_opt, prop_f32_opt, prop_str},
};

/// Internal shader handle for forward and deferred clipping fragment passes (`clipping.wesl`).
pub const CLIPPING_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("93b4f12a-4c6e-41e0-9f51-19b8a0d2e311");
/// Internal shader handle for depth/normal prepass clipping (`clipping_prepass.wesl`).
pub const CLIPPING_PREPASS_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("93b4f12a-4c6e-41e0-9f51-19b8a0d2e312");

/// Maximum simultaneous world-space clipping planes applied per leaf mesh.
pub const MAX_CLIP_PLANES: usize = 4;

/// GPU material extension appending up to 4 world-space clipping planes to [`StandardMaterial`].
#[derive(Asset, AsBindGroup, Reflect, Debug, Clone, PartialEq, Default)]
pub struct ClippingExtension {
    /// Plane equations `(nx, ny, nz, d)` in world space; fragments with `dot(pos, n) + d < 0` discard.
    #[uniform(100)]
    pub planes: [Vec4; MAX_CLIP_PLANES],
    /// `x` = active plane count (`0..=4`), `y/z/w` = 16-byte WebGL2 alignment padding.
    #[uniform(100)]
    pub count_and_pad: UVec4,
}

impl ClippingExtension {
    /// Builds a [`ClippingExtension`] from active world-space `(nx, ny, nz, d)` plane vectors.
    #[must_use]
    pub fn from_planes(planes: &[Vec4]) -> Self {
        let mut arr = [Vec4::ZERO; MAX_CLIP_PLANES];
        let count = planes.len().min(MAX_CLIP_PLANES);
        arr[..count].copy_from_slice(&planes[..count]);
        Self {
            planes: arr,
            count_and_pad: UVec4::new(count as u32, 0, 0, 0),
        }
    }
}

impl MaterialExtension for ClippingExtension {
    fn fragment_shader() -> ShaderRef {
        CLIPPING_SHADER_HANDLE.into()
    }

    fn deferred_fragment_shader() -> ShaderRef {
        CLIPPING_SHADER_HANDLE.into()
    }

    fn prepass_fragment_shader() -> ShaderRef {
        CLIPPING_PREPASS_SHADER_HANDLE.into()
    }
}

/// Type alias for a `StandardMaterial` augmented with [`ClippingExtension`].
pub type ClippableStandardMaterial = ExtendedMaterial<StandardMaterial, ClippingExtension>;

/// Attached to cutter entities (`Primitive` with `clippingEnabled`/`clip` + `clipping_target_id`,
/// or self-clipping `GltfModel`).
#[derive(Component, Debug, Clone)]
pub struct ClipPlaneCutter {
    /// Canvas slot index.
    pub slot: usize,
    /// Target `node_id` whose leaf meshes should be clipped.
    pub target_node_id: String,
    /// Plane normal in the cutter entity's local space.
    pub local_normal: Vec3,
    /// Plane distance offset along `local_normal` in world space after rotation.
    pub local_offset: f32,
}

/// Attached ONLY to leaf mesh entities (`Primitive` / `GltfModel` `Mesh3d`) eligible for clipping.
///
/// Never attached to `TransformGroup` nodes (`E5`).
#[derive(Component, Debug, Clone)]
pub struct ClipLeafTarget {
    /// Canvas slot index.
    pub slot: usize,
    /// Owning scene node ID (`Primitive` or `GltfModel`).
    pub node_id: String,
}

/// **E5** guard: returns `true` only for leaf-mesh node kinds (`Primitive` or `GltfModel`),
/// explicitly rejecting `TransformGroup`.
#[must_use]
pub const fn can_accept_clip_target(kind: TwinNodeKind) -> bool {
    matches!(kind, TwinNodeKind::Primitive | TwinNodeKind::GltfModel)
}

fn extra_prop_vec3_any(node: &TwinSceneNode, keys: &[&str]) -> Option<Vec3> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Vec3(v)) if v.iter().all(|c| c.is_finite()) => {
                return Some(Vec3::from_array(*v));
            }
            Some(TwinPropValue::FloatList(v))
                if v.len() >= 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
            {
                return Some(Vec3::new(v[0] as f32, v[1] as f32, v[2] as f32));
            }
            Some(TwinPropValue::Str(s)) => {
                let normalized = s.replace('，', ",");
                let parts: Vec<f32> = normalized
                    .split(',')
                    .filter_map(|p| p.trim().parse::<f32>().ok())
                    .filter(|v| v.is_finite())
                    .collect();
                if parts.len() >= 3 {
                    return Some(Vec3::new(parts[0], parts[1], parts[2]));
                }
            }
            _ => {}
        }
    }
    None
}

/// Configuration resolved for a `TransformGroup` `clippingPlane` cutter (`E5`).
#[derive(Debug, Clone, PartialEq)]
pub struct TransformGroupClipConfig {
    /// Validated leaf-mesh target node ID.
    pub target_node_id: String,
    /// Plane normal in the cutter entity's local space (defaults to `[1, 0, 0]`).
    pub local_normal: Vec3,
    /// Plane distance offset along `local_normal`.
    pub local_offset: f32,
    /// Optional cutter visual opacity (`0.0..=1.0`).
    pub cutter_opacity: Option<f32>,
}

/// **E5** validated clipping configuration for `TransformGroup` nodes with `clippingPlane == true`:
/// returns `Some(...)` only when `targetId` / `clippingTargetId` resolves to a valid leaf mesh
/// (`can_accept_clip_target`), rejecting `TransformGroup` targets.
#[must_use]
pub fn resolve_valid_transform_group_clipping(
    node: &TwinSceneNode,
    nodes: &[TwinSceneNode],
) -> Option<TransformGroupClipConfig> {
    if node.kind != TwinNodeKind::TransformGroup {
        return None;
    }
    let enabled = prop_bool_opt(
        node,
        &["clippingPlane", "clipping-plane", "clippingEnabled", "clip"],
    )
    .unwrap_or(false);
    if !enabled {
        return None;
    }
    let target_id = prop_str(
        node,
        &[
            "targetId",
            "clippingTargetId",
            "clipping_target_id",
            "target-id",
            "clipping-target-id",
            "targetNodeId",
        ],
    )?
    .to_owned();
    let valid_target = match nodes.iter().find(|cand| cand.id == target_id) {
        Some(target_node) => can_accept_clip_target(target_node.kind).then_some(target_id),
        None => Some(target_id),
    }?;
    let raw_normal = extra_prop_vec3_any(node, &["normal", "clippingNormal", "clipping-normal"])
        .unwrap_or(Vec3::X);
    let local_normal = if raw_normal.is_finite() && raw_normal.length_squared() > 1e-8 {
        raw_normal.normalize()
    } else {
        Vec3::X
    };
    let local_offset = prop_f32_opt(
        node,
        &[
            "offset",
            "clippingOffset",
            "clipping-offset",
            "clippingDistance",
            "clipping-distance",
        ],
    )
    .unwrap_or(0.0);
    let cutter_opacity =
        prop_f32_opt(node, &["cutterOpacity", "cutter-opacity"]).map(|v| v.clamp(0.0, 1.0));
    Some(TransformGroupClipConfig {
        target_node_id: valid_target,
        local_normal,
        local_offset,
        cutter_opacity,
    })
}

/// Extracts the clipping target node ID when a `Primitive` acts as an active clipping cutter (`E5`).
#[must_use]
pub fn primitive_clipping_target(node: &TwinSceneNode) -> Option<String> {
    if node.kind != TwinNodeKind::Primitive {
        return None;
    }
    let enabled = prop_bool_opt(node, &["clippingEnabled", "clip"]).unwrap_or(false);
    if !enabled {
        return None;
    }
    match &node.payload {
        Some(TwinNodePayload::Primitive {
            clipping_target_id: Some(target),
            ..
        }) if !target.trim().is_empty() => Some(target.trim().to_owned()),
        _ => None,
    }
}

/// **E5** validated clipping target resolution for `Primitive` cutters:
/// returns `Some(target_id)` only when `target_id` does not resolve to a non-leaf `TwinSceneNode`
/// (explicitly rejecting `TransformGroup` and other `!can_accept_clip_target` nodes while still
/// allowing legacy `LayerNode` prefabs not listed in `nodes`).
#[must_use]
pub fn resolve_valid_primitive_clipping_target(
    node: &TwinSceneNode,
    nodes: &[TwinSceneNode],
) -> Option<String> {
    let target_id = primitive_clipping_target(node)?;
    match nodes.iter().find(|cand| cand.id == target_id) {
        Some(target_node) => can_accept_clip_target(target_node.kind).then_some(target_id),
        None => Some(target_id),
    }
}

/// Computes world-space plane equation `(nx, ny, nz, d)` from a [`ClipPlaneCutter`] and its [`GlobalTransform`].
#[must_use]
pub fn compute_world_clip_plane(cutter: &ClipPlaneCutter, gt: &GlobalTransform) -> Vec4 {
    let (_, rot, pos) = gt.to_scale_rotation_translation();
    let local_n = if cutter.local_normal.length_squared() > 1e-8 {
        cutter.local_normal.normalize()
    } else {
        Vec3::Y
    };
    let world_n = (rot * local_n).normalize_or_zero();
    let n = if world_n.length_squared() > 1e-8 {
        world_n
    } else {
        Vec3::Y
    };
    let offset = if cutter.local_offset.is_finite() {
        cutter.local_offset
    } else {
        0.0
    };
    let d = -n.dot(pos) - offset;
    Vec4::new(n.x, n.y, n.z, d)
}

/// Marker attached to leaf targets that currently carry active clipping planes so
/// [`sync_clipping_planes`] can short-circuit in O(1) when neither cutters nor clipped targets exist.
#[derive(Component, Debug, Default, Clone, Copy)]
pub struct ActiveClippedTarget;

#[derive(Default, Clone, Copy)]
struct TargetClipPlanes {
    planes: [Vec4; MAX_CLIP_PLANES],
    count: usize,
}

/// Upgradable `Mesh3d` query (standard material only) disjoint from extended-material and
/// temporary viewport-shading override entities.
type UpgradeLeafQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static ClipLeafTarget,
        &'static MeshMaterial3d<StandardMaterial>,
    ),
    (
        Without<MeshMaterial3d<ClippableStandardMaterial>>,
        Without<MeshMaterial3d<PbrExtendedMaterial>>,
        Without<PendingPbrExtUpgrade>,
        Without<crate::shading::ShadingOverrideBackup>,
    ),
>;

/// Active clipped target entities that currently hold a clippable or PBR-extended material.
///
/// Filtering on material presence ensures entities whose extended material was temporarily hidden
/// (e.g. `ShadingOverrideBackup` Solid/Wireframe mode) or permanently removed do not defeat the
/// O(1) idle short-circuit while still waking cleanup immediately if the material is restored.
type ActiveClippedQuery<'w, 's> = Query<
    'w,
    's,
    (),
    (
        With<ActiveClippedTarget>,
        Or<(
            With<MeshMaterial3d<ClippableStandardMaterial>>,
            With<MeshMaterial3d<PbrExtendedMaterial>>,
        )>,
    ),
>;

/// Already-upgraded `Mesh3d` query for live plane updates.
type UpdateLeafQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static ClipLeafTarget,
        &'static MeshMaterial3d<ClippableStandardMaterial>,
        Option<&'static ActiveClippedTarget>,
    ),
    Without<MeshMaterial3d<StandardMaterial>>,
>;

type UpdatePbrExtLeafQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static ClipLeafTarget,
        &'static MeshMaterial3d<PbrExtendedMaterial>,
        Option<&'static crate::materials::SharedPbrExtBatch>,
        Option<&'static ActiveClippedTarget>,
    ),
>;

/// Synchronizes active [`ClipPlaneCutter`] world planes onto targeted [`ClipLeafTarget`] leaf meshes.
#[allow(clippy::too_many_arguments)]
pub fn sync_clipping_planes(
    mut commands: Commands,
    cutters: Query<(&ClipPlaneCutter, &GlobalTransform)>,
    active_clipped: ActiveClippedQuery<'_, '_>,
    upgrade_targets: UpgradeLeafQuery<'_, '_>,
    update_targets: UpdateLeafQuery<'_, '_>,
    pbr_ext_targets: UpdatePbrExtLeafQuery<'_, '_>,
    std_materials: Res<Assets<StandardMaterial>>,
    mut ext_materials: ResMut<Assets<ClippableStandardMaterial>>,
    mut pbr_ext_materials: Option<ResMut<Assets<PbrExtendedMaterial>>>,
) {
    if cutters.is_empty() && active_clipped.is_empty() {
        return;
    }

    let mut planes_by_target: HashMap<(usize, &str), TargetClipPlanes> = HashMap::new();
    for (cutter, gt) in &cutters {
        let entry = planes_by_target
            .entry((cutter.slot, cutter.target_node_id.as_str()))
            .or_default();
        if entry.count < MAX_CLIP_PLANES {
            entry.planes[entry.count] = compute_world_clip_plane(cutter, gt);
            entry.count += 1;
        }
    }

    if !planes_by_target.is_empty() {
        for (entity, target, std_mat_handle) in &upgrade_targets {
            let Some(tp) = planes_by_target.get(&(target.slot, target.node_id.as_str())) else {
                continue;
            };
            if tp.count == 0 {
                continue;
            }
            let Some(base) = std_materials.get(&std_mat_handle.0) else {
                continue;
            };
            let ext_handle = ext_materials.add(ClippableStandardMaterial {
                base: base.clone(),
                extension: ClippingExtension::from_planes(&tp.planes[..tp.count]),
            });
            commands
                .entity(entity)
                .remove::<MeshMaterial3d<StandardMaterial>>()
                .insert((MeshMaterial3d(ext_handle), ActiveClippedTarget));
        }
    }

    for (entity, target, ext_mat_handle, active_opt) in &update_targets {
        if planes_by_target.is_empty() && active_opt.is_none() {
            continue;
        }
        let desired = planes_by_target
            .get(&(target.slot, target.node_id.as_str()))
            .map_or_else(ClippingExtension::default, |tp| {
                ClippingExtension::from_planes(&tp.planes[..tp.count])
            });
        let Some(current) = ext_materials.get(&ext_mat_handle.0) else {
            continue;
        };
        let has_active_planes = desired.count_and_pad.x > 0;
        if current.extension != desired
            && let Some(mut mat_mut) = ext_materials.get_mut(&ext_mat_handle.0)
        {
            mat_mut.extension = desired;
        }
        if has_active_planes && active_opt.is_none() {
            commands.entity(entity).insert(ActiveClippedTarget);
        } else if !has_active_planes && active_opt.is_some() {
            commands.entity(entity).remove::<ActiveClippedTarget>();
        }
    }

    if !pbr_ext_targets.is_empty() && pbr_ext_materials.is_some() {
        for (entity, target, pbr_mat_handle, batch_opt, active_opt) in &pbr_ext_targets {
            if planes_by_target.is_empty() && active_opt.is_none() {
                continue;
            }
            let tp = planes_by_target
                .get(&(target.slot, target.node_id.as_str()))
                .copied()
                .unwrap_or_default();
            let desired_planes = tp.planes;
            let desired_count = tp.count as f32;
            let Some(current) = pbr_ext_materials
                .as_deref()
                .and_then(|mats| mats.get(&pbr_mat_handle.0))
            else {
                continue;
            };
            let dirty = current.extension.uniforms.clip_planes != desired_planes
                || (current.extension.uniforms.clip_and_vf_meta.x - desired_count).abs() > 1e-4;
            if dirty {
                if let Some(batch) = batch_opt
                    && !batch.isolated
                {
                    if desired_count > 0.0 {
                        let mut isolated_mat = current.clone();
                        isolated_mat.extension.uniforms.clip_planes = desired_planes;
                        isolated_mat.extension.uniforms.clip_and_vf_meta.x = desired_count;
                        if let Some(pbr_mats) = pbr_ext_materials.as_deref_mut() {
                            let priv_h = pbr_mats.add(isolated_mat);
                            let mut next_batch = *batch;
                            next_batch.isolated = true;
                            commands.entity(entity).insert((
                                MeshMaterial3d(priv_h),
                                next_batch,
                                ActiveClippedTarget,
                            ));
                            continue;
                        }
                    }
                } else if let Some(mut mat_mut) = pbr_ext_materials
                    .as_deref_mut()
                    .and_then(|mats| mats.get_mut(&pbr_mat_handle.0))
                {
                    mat_mut.extension.uniforms.clip_planes = desired_planes;
                    mat_mut.extension.uniforms.clip_and_vf_meta.x = desired_count;
                }
            }
            let has_active_planes = tp.count > 0;
            if has_active_planes && active_opt.is_none() {
                commands.entity(entity).insert(ActiveClippedTarget);
            } else if !has_active_planes && active_opt.is_some() {
                commands.entity(entity).remove::<ActiveClippedTarget>();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ClipLeafTarget, ClipPlaneCutter, ClippableStandardMaterial, ClippingExtension,
        can_accept_clip_target, compute_world_clip_plane, primitive_clipping_target,
        resolve_valid_primitive_clipping_target, resolve_valid_transform_group_clipping,
        sync_clipping_planes,
    };
    use bevy::prelude::*;
    use digitaltwin_scene::{
        TwinNodeKind, TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneNode,
    };

    #[test]
    fn e5_rejects_transform_group_and_accepts_leaf_meshes_only() {
        assert!(!can_accept_clip_target(TwinNodeKind::TransformGroup));
        assert!(can_accept_clip_target(TwinNodeKind::Primitive));
        assert!(can_accept_clip_target(TwinNodeKind::GltfModel));
    }

    #[test]
    fn primitive_clipping_target_reads_extra_props_and_computes_plane() {
        let mut cutter_node = TwinSceneNode {
            id: "ground-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 1.0,
                hemisphere_ratio: 1.0,
                width: 100.0,
                height: 1.0,
                depth: 100.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: Some("gltf-1".to_owned()),
            }),
            ..TwinSceneNode::default()
        };
        assert!(primitive_clipping_target(&cutter_node).is_none());

        cutter_node
            .extra_props
            .insert("clippingEnabled".to_owned(), TwinPropValue::Bool(true));
        assert_eq!(
            primitive_clipping_target(&cutter_node).as_deref(),
            Some("gltf-1")
        );

        let cutter = ClipPlaneCutter {
            slot: 0,
            target_node_id: "gltf-1".to_owned(),
            local_normal: Vec3::Y,
            local_offset: 0.0,
        };
        let gt = GlobalTransform::from_translation(Vec3::new(0.0, 5.0, 0.0));
        let plane = compute_world_clip_plane(&cutter, &gt);
        assert!((plane.y - 1.0).abs() < 1e-5);
        assert!((plane.w + 5.0).abs() < 1e-5);
    }

    #[test]
    fn sync_clipping_planes_upgrades_leaf_material_and_updates_uniform() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<StandardMaterial>();
        app.init_asset::<ClippableStandardMaterial>();
        app.add_systems(Update, sync_clipping_planes);

        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let cutter_e = app
            .world_mut()
            .spawn((
                ClipPlaneCutter {
                    slot: 0,
                    target_node_id: "leaf-1".to_owned(),
                    local_normal: Vec3::Y,
                    local_offset: 0.0,
                },
                GlobalTransform::from_translation(Vec3::new(0.0, 2.0, 0.0)),
            ))
            .id();

        let target_e = app
            .world_mut()
            .spawn((
                ClipLeafTarget {
                    slot: 0,
                    node_id: "leaf-1".to_owned(),
                },
                MeshMaterial3d(std_mat),
            ))
            .id();

        app.update();

        let ext_handle = app
            .world()
            .entity(target_e)
            .get::<MeshMaterial3d<ClippableStandardMaterial>>()
            .expect("leaf upgraded to ClippableStandardMaterial")
            .0
            .clone();
        assert!(
            app.world()
                .entity(target_e)
                .get::<MeshMaterial3d<StandardMaterial>>()
                .is_none()
        );
        let ext = app
            .world()
            .resource::<Assets<ClippableStandardMaterial>>()
            .get(&ext_handle)
            .expect("extended material asset");
        assert_eq!(ext.extension.count_and_pad.x, 1);
        assert!((ext.extension.planes[0].w + 2.0).abs() < 1e-5);

        // Move cutter and verify live uniform update
        *app.world_mut()
            .entity_mut(cutter_e)
            .get_mut::<GlobalTransform>()
            .expect("cutter gt") = GlobalTransform::from_translation(Vec3::new(0.0, 7.0, 0.0));
        app.update();

        let updated = app
            .world()
            .resource::<Assets<ClippableStandardMaterial>>()
            .get(&ext_handle)
            .expect("updated extended material");
        assert_eq!(
            updated.extension,
            ClippingExtension::from_planes(&[Vec4::new(0.0, 1.0, 0.0, -7.0)])
        );
    }

    #[test]
    fn resolve_valid_primitive_clipping_target_rejects_transform_group_and_accepts_leaf_mesh() {
        let group = TwinSceneNode {
            id: "grp-1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let box_leaf = TwinSceneNode {
            id: "box-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            ..TwinSceneNode::default()
        };
        let mut cutter = TwinSceneNode {
            id: "plane-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 1.0,
                hemisphere_ratio: 1.0,
                width: 10.0,
                height: 1.0,
                depth: 10.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: Some("grp-1".to_owned()),
            }),
            ..TwinSceneNode::default()
        };
        cutter
            .extra_props
            .insert("clippingEnabled".to_owned(), TwinPropValue::Bool(true));

        let nodes = vec![group, box_leaf, cutter.clone()];
        assert!(resolve_valid_primitive_clipping_target(&cutter, &nodes).is_none());

        if let Some(TwinNodePayload::Primitive {
            clipping_target_id, ..
        }) = &mut cutter.payload
        {
            *clipping_target_id = Some("box-1".to_owned());
        }
        assert_eq!(
            resolve_valid_primitive_clipping_target(&cutter, &nodes).as_deref(),
            Some("box-1")
        );
    }

    #[test]
    fn resolve_valid_transform_group_clipping_enforces_e5_and_parses_plane_props() {
        let group_target = TwinSceneNode {
            id: "grp-target".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let gltf_leaf = TwinSceneNode {
            id: "gltf-leaf".to_owned(),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        let mut cutter_grp = TwinSceneNode {
            id: "clip-plane-1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        cutter_grp
            .extra_props
            .insert("clippingPlane".to_owned(), TwinPropValue::Bool(true));
        cutter_grp.extra_props.insert(
            "targetId".to_owned(),
            TwinPropValue::Str("grp-target".to_owned()),
        );

        let nodes = vec![group_target, gltf_leaf, cutter_grp.clone()];
        assert!(
            resolve_valid_transform_group_clipping(&cutter_grp, &nodes).is_none(),
            "E5 must reject TransformGroup targets"
        );

        cutter_grp.extra_props.insert(
            "targetId".to_owned(),
            TwinPropValue::Str("gltf-leaf".to_owned()),
        );
        let default_cfg = resolve_valid_transform_group_clipping(&cutter_grp, &nodes)
            .expect("leaf GltfModel target accepted");
        assert_eq!(default_cfg.target_node_id, "gltf-leaf");
        assert_eq!(default_cfg.local_normal, Vec3::X);
        assert_eq!(default_cfg.local_offset, 0.0);
        assert!(default_cfg.cutter_opacity.is_none());

        cutter_grp
            .extra_props
            .insert("normal".to_owned(), TwinPropValue::Vec3([0.0, 2.0, 0.0]));
        cutter_grp
            .extra_props
            .insert("offset".to_owned(), TwinPropValue::Float(1.25));
        cutter_grp
            .extra_props
            .insert("cutterOpacity".to_owned(), TwinPropValue::Float(0.0));
        let custom_cfg = resolve_valid_transform_group_clipping(&cutter_grp, &nodes)
            .expect("custom props parsed");
        assert_eq!(custom_cfg.local_normal, Vec3::Y);
        assert!((custom_cfg.local_offset - 1.25).abs() < 1e-5);
        assert_eq!(custom_cfg.cutter_opacity, Some(0.0));
    }

    #[test]
    fn sync_clipping_planes_short_circuits_idle_and_clears_after_cutter_despawn_and_material_restore()
     {
        use super::{ActiveClippedTarget, PbrExtendedMaterial};
        use crate::materials::pbr_ext::PbrSurfaceExtension;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<StandardMaterial>();
        app.init_asset::<ClippableStandardMaterial>();
        app.init_asset::<PbrExtendedMaterial>();
        app.add_systems(Update, sync_clipping_planes);

        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let pbr_mat = app
            .world_mut()
            .resource_mut::<Assets<PbrExtendedMaterial>>()
            .add(PbrExtendedMaterial {
                base: StandardMaterial::default(),
                extension: PbrSurfaceExtension::default(),
            });
        let pbr_mat_id = pbr_mat.id();

        let std_leaf = app
            .world_mut()
            .spawn((
                ClipLeafTarget {
                    slot: 0,
                    node_id: "leaf-std".to_owned(),
                },
                MeshMaterial3d(std_mat),
            ))
            .id();
        let pbr_leaf = app
            .world_mut()
            .spawn((
                ClipLeafTarget {
                    slot: 0,
                    node_id: "leaf-pbr".to_owned(),
                },
                MeshMaterial3d(pbr_mat.clone()),
            ))
            .id();

        // Advance cursors past initial creation events.
        let mut clip_cursor = app
            .world()
            .resource::<Messages<AssetEvent<ClippableStandardMaterial>>>()
            .get_cursor();
        let _ = clip_cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<ClippableStandardMaterial>>>(),
            )
            .count();
        let mut pbr_cursor = app
            .world()
            .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>()
            .get_cursor();
        let _ = pbr_cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>(),
            )
            .count();

        // Idle frame with zero cutters and zero ActiveClippedTarget -> O(1) short-circuit.
        app.update();
        assert!(
            app.world()
                .entity(std_leaf)
                .get::<MeshMaterial3d<StandardMaterial>>()
                .is_some()
        );
        assert!(
            app.world()
                .entity(std_leaf)
                .get::<ActiveClippedTarget>()
                .is_none()
        );
        assert!(
            app.world()
                .entity(pbr_leaf)
                .get::<ActiveClippedTarget>()
                .is_none()
        );
        assert!(
            !pbr_cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. }))
        );

        // Spawn cutters for both leaves -> applies clipping planes and marks ActiveClippedTarget.
        let std_cutter = app
            .world_mut()
            .spawn((
                ClipPlaneCutter {
                    slot: 0,
                    target_node_id: "leaf-std".to_owned(),
                    local_normal: Vec3::Y,
                    local_offset: 0.0,
                },
                GlobalTransform::from_translation(Vec3::new(0.0, 3.0, 0.0)),
            ))
            .id();
        let pbr_cutter = app
            .world_mut()
            .spawn((
                ClipPlaneCutter {
                    slot: 0,
                    target_node_id: "leaf-pbr".to_owned(),
                    local_normal: Vec3::X,
                    local_offset: 1.0,
                },
                GlobalTransform::from_translation(Vec3::new(2.0, 0.0, 0.0)),
            ))
            .id();
        app.update();

        let ext_handle = app
            .world()
            .entity(std_leaf)
            .get::<MeshMaterial3d<ClippableStandardMaterial>>()
            .expect("std_leaf upgraded")
            .0
            .clone();
        assert!(
            app.world()
                .entity(std_leaf)
                .get::<ActiveClippedTarget>()
                .is_some()
        );
        assert!(
            app.world()
                .entity(pbr_leaf)
                .get::<ActiveClippedTarget>()
                .is_some()
        );
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_handle)
                .expect("clip mat")
                .extension
                .count_and_pad
                .x,
            1
        );
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(pbr_mat_id)
                .expect("pbr mat")
                .extension
                .uniforms
                .clip_and_vf_meta
                .x,
            1.0
        );

        // Drain events, then verify static-cutter steady frame emits zero Modified events.
        let _ = clip_cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<ClippableStandardMaterial>>>(),
            )
            .count();
        let _ = pbr_cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>(),
            )
            .count();
        app.update();
        assert!(
            !clip_cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<ClippableStandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. }))
        );
        assert!(
            !pbr_cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. }))
        );

        // Simulate Solid-shading override temporarily removing PbrExtendedMaterial while cutters despawn.
        app.world_mut()
            .entity_mut(pbr_leaf)
            .remove::<MeshMaterial3d<PbrExtendedMaterial>>();
        app.world_mut().entity_mut(std_cutter).despawn();
        app.world_mut().entity_mut(pbr_cutter).despawn();
        app.update();

        // std_leaf must clear immediately and drop ActiveClippedTarget.
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_handle)
                .expect("cleared clip mat")
                .extension,
            ClippingExtension::default()
        );
        assert!(
            app.world()
                .entity(std_leaf)
                .get::<ActiveClippedTarget>()
                .is_none()
        );
        // pbr_leaf must retain ActiveClippedTarget until its material is restored.
        assert!(
            app.world()
                .entity(pbr_leaf)
                .get::<ActiveClippedTarget>()
                .is_some()
        );

        // Restore PbrExtendedMaterial (simulating return to Rendered shading) -> planes clear and marker drops.
        app.world_mut()
            .entity_mut(pbr_leaf)
            .insert(MeshMaterial3d(pbr_mat));
        app.update();
        let cleared_pbr = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(pbr_mat_id)
            .expect("cleared pbr mat");
        assert_eq!(cleared_pbr.extension.uniforms.clip_and_vf_meta.x, 0.0);
        assert_eq!(cleared_pbr.extension.uniforms.clip_planes, [Vec4::ZERO; 4]);
        assert!(
            app.world()
                .entity(pbr_leaf)
                .get::<ActiveClippedTarget>()
                .is_none()
        );

        // Idle frame after full cleanup emits zero Modified events.
        let _ = clip_cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<ClippableStandardMaterial>>>(),
            )
            .count();
        let _ = pbr_cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>(),
            )
            .count();
        app.update();
        assert!(
            !clip_cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<ClippableStandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. }))
        );
        assert!(
            !pbr_cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { .. }))
        );

        // Spawning a new cutter later re-activates clipping on the already-upgraded std_leaf.
        app.world_mut().spawn((
            ClipPlaneCutter {
                slot: 0,
                target_node_id: "leaf-std".to_owned(),
                local_normal: Vec3::Z,
                local_offset: 0.5,
            },
            GlobalTransform::IDENTITY,
        ));
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_handle)
                .expect("reactivated clip mat")
                .extension
                .count_and_pad
                .x,
            1
        );
        assert!(
            app.world()
                .entity(std_leaf)
                .get::<ActiveClippedTarget>()
                .is_some()
        );
    }

    #[test]
    fn sync_clipping_planes_handles_multi_cutter_retarget_and_shading_override_safely() {
        use super::{ActiveClippedTarget, MAX_CLIP_PLANES, PbrExtendedMaterial};
        use crate::{
            materials::pbr_ext::PbrSurfaceExtension,
            shading::{ShadingOriginalMaterial, ShadingOverrideBackup},
        };
        use digitaltwin_scene::TwinViewportShading;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<StandardMaterial>();
        app.init_asset::<ClippableStandardMaterial>();
        app.init_asset::<PbrExtendedMaterial>();
        app.add_systems(Update, sync_clipping_planes);

        let std_mat_a = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let solid_override_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let pbr_mat_b = app
            .world_mut()
            .resource_mut::<Assets<PbrExtendedMaterial>>()
            .add(PbrExtendedMaterial {
                base: StandardMaterial::default(),
                extension: PbrSurfaceExtension::default(),
            });
        let pbr_mat_b_id = pbr_mat_b.id();
        let pbr_mat_shaded = app
            .world_mut()
            .resource_mut::<Assets<PbrExtendedMaterial>>()
            .add(PbrExtendedMaterial {
                base: StandardMaterial::default(),
                extension: PbrSurfaceExtension::default(),
            });

        let leaf_a = app
            .world_mut()
            .spawn((
                ClipLeafTarget {
                    slot: 0,
                    node_id: "leaf-a".to_owned(),
                },
                MeshMaterial3d(std_mat_a),
            ))
            .id();
        let leaf_b = app
            .world_mut()
            .spawn((
                ClipLeafTarget {
                    slot: 0,
                    node_id: "leaf-b".to_owned(),
                },
                MeshMaterial3d(pbr_mat_b),
            ))
            .id();
        // Entity temporarily in Solid viewport shading mode (holds StandardMaterial + ShadingOverrideBackup).
        let shaded_leaf = app
            .world_mut()
            .spawn((
                ClipLeafTarget {
                    slot: 0,
                    node_id: "leaf-a".to_owned(),
                },
                MeshMaterial3d(solid_override_mat.clone()),
                ShadingOverrideBackup {
                    applied_mode: TwinViewportShading::Solid,
                    original_mesh: None,
                    original_material: ShadingOriginalMaterial::PbrExt(pbr_mat_shaded),
                },
            ))
            .id();

        // Spawn 5 cutters targeting leaf-a -> clamps cleanly to MAX_CLIP_PLANES (4).
        let mut cutters = Vec::new();
        for i in 0..5 {
            cutters.push(
                app.world_mut()
                    .spawn((
                        ClipPlaneCutter {
                            slot: 0,
                            target_node_id: "leaf-a".to_owned(),
                            local_normal: Vec3::Y,
                            local_offset: i as f32,
                        },
                        GlobalTransform::IDENTITY,
                    ))
                    .id(),
            );
        }
        app.update();

        let ext_a_handle = app
            .world()
            .entity(leaf_a)
            .get::<MeshMaterial3d<ClippableStandardMaterial>>()
            .expect("leaf_a upgraded")
            .0
            .clone();
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_a_handle)
                .expect("ext_a")
                .extension
                .count_and_pad
                .x,
            MAX_CLIP_PLANES as u32
        );
        // Solid-overridden entity must NOT be upgraded into ClippableStandardMaterial (prevents dual materials on restore).
        assert!(
            app.world()
                .entity(shaded_leaf)
                .get::<MeshMaterial3d<ClippableStandardMaterial>>()
                .is_none(),
            "ShadingOverrideBackup entity must not be upgraded to ClippableStandardMaterial"
        );
        assert_eq!(
            app.world()
                .entity(shaded_leaf)
                .get::<MeshMaterial3d<StandardMaterial>>()
                .expect("solid override preserved")
                .0
                .id(),
            solid_override_mat.id()
        );

        // Despawn 3 of the 5 cutters -> 2 cutters remain, count drops to 2 and ActiveClippedTarget stays attached.
        for c in cutters.drain(2..) {
            app.world_mut().entity_mut(c).despawn();
        }
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_a_handle)
                .expect("ext_a 2 planes")
                .extension
                .count_and_pad
                .x,
            2
        );
        assert!(
            app.world()
                .entity(leaf_a)
                .get::<ActiveClippedTarget>()
                .is_some()
        );

        // Despawn 1 more cutter (2 -> 1), then retarget the last surviving cutter in-place from leaf-a to leaf-b.
        app.world_mut()
            .entity_mut(cutters.pop().expect("second cutter"))
            .despawn();
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_a_handle)
                .expect("ext_a 1 plane")
                .extension
                .count_and_pad
                .x,
            1
        );

        let surviving_cutter = cutters[0];
        app.world_mut()
            .entity_mut(surviving_cutter)
            .get_mut::<ClipPlaneCutter>()
            .expect("cutter")
            .target_node_id = "leaf-b".to_owned();
        app.update();

        // leaf-a must clear to 0 planes and drop ActiveClippedTarget; leaf-b must activate with 1 plane.
        assert_eq!(
            app.world()
                .resource::<Assets<ClippableStandardMaterial>>()
                .get(&ext_a_handle)
                .expect("ext_a cleared")
                .extension,
            ClippingExtension::default()
        );
        assert!(
            app.world()
                .entity(leaf_a)
                .get::<ActiveClippedTarget>()
                .is_none()
        );
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(pbr_mat_b_id)
                .expect("pbr_b clipped")
                .extension
                .uniforms
                .clip_and_vf_meta
                .x,
            1.0
        );
        assert!(
            app.world()
                .entity(leaf_b)
                .get::<ActiveClippedTarget>()
                .is_some()
        );

        // Steady frame with static cutter on leaf-b must not mutably deref Assets<PbrExtendedMaterial>.
        app.world_mut().clear_trackers();
        app.update();
        assert!(
            !app.world()
                .resource_ref::<Assets<PbrExtendedMaterial>>()
                .is_changed(),
            "steady clipped frame must not mark Assets<PbrExtendedMaterial> changed"
        );
    }
}
