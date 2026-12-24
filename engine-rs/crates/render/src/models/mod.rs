//! M3.1 Model, Primitive, Instancing, Clipping, Room Culling, and Parametric Line subsystem (`F10`).

pub mod clipping;
pub mod gltf_loader;
pub mod instancing;
pub mod mesh_formats;
pub mod physics;
pub mod primitives;
pub mod role;
pub mod room_culling;
pub mod static_batch;

use bevy::{
    asset::{RenderAssetUsages, load_internal_asset},
    camera::{primitives::MeshAabb, visibility::RenderLayers},
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    light::{NotShadowCaster, NotShadowReceiver},
    math::{Affine2, Affine3A},
    pbr::MaterialPlugin,
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
    transform::TransformSystems,
};
use digitaltwin_scene::{TwinFaceCameraMode, TwinNodeKind, TwinPropValue, TwinSceneNode};

use crate::{
    materials::pbr_ext::PbrExtendedMaterial,
    node_props::prop_f32_opt,
    registry::{NodeVisualRegistry, NodeWorldBounds},
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

/// Smooth runtime hover/selection Y-lift animation state on a 3D map region `TransformGroup`.
#[derive(Component, Debug, Clone)]
pub struct Map3dRegionAnimGroup {
    pub slot: usize,
    pub node_id: String,
    pub base_y: f32,
    pub current_lift: f32,
    pub hover_lift: f32,
    pub select_lift: f32,
    pub interactive: bool,
}

/// Zero-rebuild in-place luminous border glow & Fresnel rim highlight tracker on 3D map meshes.
#[derive(Component, Debug, Clone)]
pub struct Map3dRegionVisualPart {
    pub slot: usize,
    pub node_id: String,
    pub region_group_id: String,
    pub part: String,
    pub base_color: Color,
    pub base_emissive: LinearRgba,
    pub highlight_on_pick: bool,
    pub highlight_color: Option<Color>,
    /// Optional UV scroll speed along border arc length (`0.0` disables flowing shimmer).
    pub border_flow_speed: f32,
    /// Tracks whether the shared 1D border flow texture has been bound to this material.
    pub border_flow_bound: bool,
    /// `0 = idle`, `1 = hovered`, `2 = selected`, `255 = uninitialized`.
    pub applied_state: u8,
    /// `0 = none`, `1 = PbrExtMaterial`, `2 = StandardMaterial`.
    pub applied_mat_kind: u8,
}

/// 60fps concentric ripple ring animation attached to 3D map region focal overlays.
#[derive(Component, Debug, Clone)]
pub struct Map3dRegionRippleAnim {
    pub base_scale: f32,
    pub max_scale: f32,
    pub phase: f32,
    pub speed: f32,
    pub base_color: Color,
}

/// 60fps smooth Y-axis rotation for a single-draw-call holographic compass base.
#[derive(Component, Debug, Clone, Copy)]
pub struct Map3dHoloBaseSpin {
    pub speed_rad: f32,
}

/// Single shared 1×64 repeating luminance-pulse texture (256 bytes VRAM) for flowing map borders.
#[derive(Resource, Default)]
pub struct Map3dBorderFlowTexture(pub Option<Handle<Image>>);

fn build_map3d_border_flow_image() -> Image {
    const H: usize = 64;
    let mut data = Vec::with_capacity(H * 4);
    for i in 0..H {
        let t = i as f32 / H as f32;
        // Smooth cosine pulse wave over 28% of loop, subtle 0.72 baseline elsewhere.
        let crest = if t < 0.28 {
            let u = t / 0.28;
            0.5 - 0.5 * (u * std::f32::consts::TAU).cos()
        } else {
            0.0
        };
        let lum = (0.72 + 0.28 * crest).clamp(0.0, 1.0);
        let alpha = (0.82 + 0.18 * crest).clamp(0.0, 1.0);
        let c = (lum * 255.0).round() as u8;
        let a = (alpha * 255.0).round() as u8;
        data.extend_from_slice(&[c, c, c, a]);
    }
    let mut img = Image::new(
        Extent3d {
            width: 1,
            height: H as u32,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::ClampToEdge,
        address_mode_v: ImageAddressMode::Repeat,
        address_mode_w: ImageAddressMode::ClampToEdge,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    img
}

pub use clipping::{
    CLIPPING_PREPASS_SHADER_HANDLE, CLIPPING_SHADER_HANDLE, ClipLeafTarget, ClipPlaneCutter,
    ClippableStandardMaterial, ClippingExtension, MAX_CLIP_PLANES, TransformGroupClipConfig,
    can_accept_clip_target, resolve_valid_primitive_clipping_target,
    resolve_valid_transform_group_clipping, sync_clipping_planes,
};
pub use gltf_loader::{
    GltfPreheatWarmup, GltfSurfaceMetadata, NeedsBoundsSync, PendingGltfModel, flip_cull_mode,
    on_gltf_world_instance_ready, poll_pending_gltf_models, register_gltf_reflect_types,
    spawn_gltf_model_node, sync_gltf_world_bounds, tick_gltf_preheat_warmup,
};
pub use instancing::{
    InstancedDrawBatchKey, LodDistanceCull, PendingInstancedMesh, build_parametric_line_mesh,
    poll_pending_instanced_meshes, spawn_instanced_mesh_node, spawn_parametric_line_node,
    update_lod_distance_culling,
};
pub use mesh_formats::{
    CachedMeshEntry, DecodedMeshAsset, MAX_SPLAT_COUNT, ModelsMeshCache, is_extended_geometry_url,
    parse_mesh_from_bytes,
};
pub use physics::{
    ModelColliderShape, ModelPhysicsBody, parse_model_physics_body, parse_physics_reset_revision,
    step_model_rigid_bodies,
};
pub use primitives::{
    BillboardMode, Map3dBatchLiftSync, Map3dRippleBatchAnim, PendingMap3dDemMesh, PrimitiveMeta,
    build_map3d_bar_batch_mesh, build_map3d_gradient_bar_mesh, build_map3d_holo_base_mesh,
    build_map3d_poi_batch_mesh, build_map3d_polygon_mesh_with_dem, build_map3d_ripple_batch_mesh,
    build_primitive_mesh, build_ripple_ring_mesh, resolve_billboard_mode, resolve_node_alpha_index,
    resolve_pending_map3d_dem_meshes, sanitized_node_scale, spawn_primitive_node,
    update_billboards, update_map3d_batch_lift_sync, update_map3d_ripple_batches,
};
pub use role::{
    OfficialModelCategory, OfficialModelRole, can_node_host_room_volume,
    classify_official_model_role, is_gltf_submesh_proxy_node,
};
pub use room_culling::{RoomCullingState, RoomVolume, parse_room_volume, update_room_culling};
pub use static_batch::{
    AUTO_BATCH_MAX_NODES_PER_CHUNK, AUTO_BATCH_MAX_VERTS_PER_CHUNK, AUTO_BATCH_MIN_BUCKET_NODES,
    StaticBatchChunk,
};

/// Cached vertex and byte counts for `Mesh3d` entities whose `Mesh` uses
/// `RenderAssetUsages::RENDER_WORLD` (CPU attributes move to RenderWorld after frame 1).
#[derive(Component, Debug, Clone, Copy, PartialEq, Eq)]
pub struct GpuOnlyMeshTelemetry {
    /// Vertex count from `Mesh::ATTRIBUTE_POSITION` prior to render-world extraction.
    pub vertex_count: u32,
    /// Approximate position buffer bytes (`vertex_count * 12`), matching `compute_slot_draw_telemetry`.
    pub approx_bytes: usize,
}

impl GpuOnlyMeshTelemetry {
    /// Extracts vertex count and approximate position buffer byte size from `mesh` before extraction.
    #[must_use]
    pub fn from_mesh(mesh: &Mesh) -> Option<Self> {
        let positions = mesh.try_attribute(Mesh::ATTRIBUTE_POSITION).ok()?;
        let v_count = positions.len();
        Some(Self {
            vertex_count: u32::try_from(v_count).unwrap_or(u32::MAX),
            approx_bytes: v_count.saturating_mul(12),
        })
    }
}

/// Runtime follower binding linking a 3D node entity to a target node ID (or `"__camera__"`).
#[derive(Component, Debug, Clone)]
pub struct FollowMeshTarget {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning scene node ID (excluded from resolving to itself).
    pub follower_id: String,
    /// Canonical target node ID (or `"__camera__"` for active slot camera).
    pub target_id: String,
}

fn ancestor_world_affine(
    start: Entity,
    child_of_q: &Query<&ChildOf>,
    tf_q: &Query<&Transform>,
) -> Affine3A {
    let mut chain = Vec::new();
    let mut cur = Some(start);
    for _ in 0..32 {
        let Some(ent) = cur else { break };
        chain.push(ent);
        cur = child_of_q.get(ent).ok().map(|c| c.0);
    }
    let mut acc = Affine3A::IDENTITY;
    for ent in chain.into_iter().rev() {
        if let Ok(tf) = tf_q.get(ent) {
            acc *= tf.compute_affine();
        }
    }
    acc
}

type FollowMeshRoTfQuery<'w, 's> = Query<'w, 's, &'static Transform>;
type FollowMeshMutTfQuery<'w, 's> = Query<'w, 's, &'static mut Transform, With<FollowMeshTarget>>;

/// Synchronizes entities with [`FollowMeshTarget`] onto their target's world translation in
/// `PostUpdate` before `TransformSystems::Propagate`.
pub fn sync_follow_mesh_targets(
    visual_registry: Option<Res<NodeVisualRegistry>>,
    followers_q: Query<(Entity, &FollowMeshTarget, Option<&ChildOf>)>,
    child_of_q: Query<&ChildOf>,
    cams_q: Query<(&Camera, &Transform, Option<&RenderLayers>), Without<FollowMeshTarget>>,
    mut tf_params: ParamSet<(FollowMeshRoTfQuery<'_, '_>, FollowMeshMutTfQuery<'_, '_>)>,
) {
    let reg = visual_registry.as_deref();
    let updates: Vec<(Entity, Vec3)> = {
        let ro_tfs = tf_params.p0();
        followers_q
            .iter()
            .filter_map(|(follower_e, bind, child_of)| {
                if bind.target_id.is_empty() || bind.target_id == bind.follower_id {
                    return None;
                }
                let target_world_pos = if bind.target_id == "__camera__" {
                    let slot_layer = RenderLayers::layer(bind.slot);
                    cams_q
                        .iter()
                        .find(|(cam, _, rl)| {
                            cam.is_active && rl.is_some_and(|l| l.intersects(&slot_layer))
                        })
                        .map(|(_, tf, _)| tf.translation)
                } else {
                    let target_e = reg?.get(bind.slot, &bind.target_id)?.root_entity?;
                    if target_e == follower_e {
                        return None;
                    }
                    Some(
                        ancestor_world_affine(target_e, &child_of_q, &ro_tfs)
                            .translation
                            .into(),
                    )
                }?;
                if !target_world_pos.is_finite() {
                    return None;
                }
                let local_pos = if let Some(parent) = child_of {
                    let parent_world = ancestor_world_affine(parent.0, &child_of_q, &ro_tfs);
                    parent_world.inverse().transform_point3(target_world_pos)
                } else {
                    target_world_pos
                };
                local_pos.is_finite().then_some((follower_e, local_pos))
            })
            .collect()
    };

    if updates.is_empty() {
        return;
    }
    if let Some(follower_e) = updates.first() {
        let _ = follower_e;
    }
    let mut mut_tfs = tf_params.p1();
    for (follower_e, local_pos) in updates {
        if let Ok(mut tf) = mut_tfs.get_mut(follower_e) {
            tf.translation = local_pos;
        }
    }
}

/// Smooth zero-rebuild transform interpolation component for `TransformGroup` state transitions
/// (e.g. hinged / sliding / roll-up doors switching between closed `"default"` and `"open"`).
#[derive(Component, Debug, Clone)]
pub struct StateTransformTween {
    pub slot: usize,
    pub node_id: String,
    pub start_pos: Vec3,
    pub start_rot: Quat,
    pub start_scale: Vec3,
    pub target_pos: Vec3,
    pub target_rot: Quat,
    pub target_scale: Vec3,
    pub elapsed_sec: f32,
    pub duration_sec: f32,
    pub bounds_dirty: bool,
}

/// Advances [`StateTransformTween`] entities at 60fps whenever [`NodeVisualRegistry`] updates their target transform.
pub fn step_state_transform_tweens(
    time: Option<Res<Time>>,
    registry: Option<Res<NodeVisualRegistry>>,
    mut q: Query<(&mut Transform, &mut StateTransformTween)>,
) {
    let dt = time
        .as_deref()
        .map_or(1.0 / 60.0, |t| t.delta_secs())
        .clamp(0.0, 0.1);
    let reg = registry.as_deref();

    for (mut tf, mut tween) in &mut q {
        if let Some(target) = reg.and_then(|r| r.slot_transform_target(tween.slot, &tween.node_id))
        {
            let changed = tween.target_pos.distance_squared(target.translation) > 1e-8
                || tween.target_rot.dot(target.rotation).abs() < 0.999995
                || tween.target_scale.distance_squared(target.scale) > 1e-8;
            if changed {
                tween.start_pos = tf.translation;
                tween.start_rot = tf.rotation;
                tween.start_scale = tf.scale;
                tween.target_pos = target.translation;
                tween.target_rot = target.rotation;
                tween.target_scale = target.scale;
                tween.duration_sec = target.duration_sec.max(0.05);
                tween.elapsed_sec = 0.0;
                tween.bounds_dirty = true;
            }
        }
        if tween.elapsed_sec < tween.duration_sec {
            tween.elapsed_sec = (tween.elapsed_sec + dt).min(tween.duration_sec);
            if tween.elapsed_sec >= tween.duration_sec {
                tf.translation = tween.target_pos;
                tf.rotation = tween.target_rot;
                tf.scale = tween.target_scale;
            } else {
                let t = (tween.elapsed_sec / tween.duration_sec).clamp(0.0, 1.0);
                let u = t * t * (3.0 - 2.0 * t);
                tf.translation = tween.start_pos.lerp(tween.target_pos, u);
                tf.rotation = tween.start_rot.slerp(tween.target_rot, u);
                tf.scale = tween.start_scale.lerp(tween.target_scale, u);
            }
            tween.bounds_dirty = true;
        }
    }
}

/// Recomputes world-space [`NodeWorldBounds`] for descendants of active [`StateTransformTween`] roots
/// in `PostUpdate` after `TransformSystems::Propagate` so ray-picking tracks animated leaves accurately.
#[allow(clippy::type_complexity)]
pub fn sync_state_tween_world_bounds(
    mut registry: Option<ResMut<NodeVisualRegistry>>,
    meshes: Option<Res<Assets<Mesh>>>,
    mut tweens: Query<(Entity, &mut StateTransformTween)>,
    children_q: Query<&Children>,
    desc_q: Query<(&TwinSceneEntity, &GlobalTransform, Option<&Mesh3d>)>,
) {
    let (Some(reg), Some(meshes)) = (registry.as_deref_mut(), meshes.as_deref()) else {
        return;
    };
    for (root_e, mut tween) in &mut tweens {
        if !tween.bounds_dirty {
            continue;
        }
        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);
        let mut any_mesh = false;
        for desc in children_q.iter_descendants(root_e) {
            let Ok((marker, gt, Some(mesh3d))) = desc_q.get(desc) else {
                continue;
            };
            let Some(mesh) = meshes.get(&mesh3d.0) else {
                continue;
            };
            let Some(aabb) = mesh.get_aabb() else {
                continue;
            };
            let affine = gt.affine();
            let world_c = affine.transform_point3(Vec3::from(aabb.center));
            let abs_m = Mat3::from(affine.matrix3).abs();
            let half = abs_m * Vec3::from(aabb.half_extents);
            let size = (half * 2.0).max(Vec3::splat(0.05));
            if world_c.is_finite() && size.is_finite() {
                reg.set_world_bounds(
                    marker.slot,
                    &marker.layer_id,
                    NodeWorldBounds {
                        center: world_c.into(),
                        size: size.into(),
                    },
                );
                min_p = min_p.min(world_c - half);
                max_p = max_p.max(world_c + half);
                any_mesh = true;
            }
        }
        if any_mesh && min_p.is_finite() && max_p.is_finite() {
            let center = (min_p + max_p) * 0.5;
            let size = (max_p - min_p).max(Vec3::splat(0.05));
            reg.set_world_bounds(
                tween.slot,
                &tween.node_id,
                NodeWorldBounds {
                    center: center.into(),
                    size: size.into(),
                },
            );
        }
        if tween.elapsed_sec >= tween.duration_sec {
            tween.bounds_dirty = false;
        }
    }
}

/// Installs the 3D models, primitives, instancing, clipping, room culling, and parametric line plugin.
pub struct ModelsPlugin;

impl Plugin for ModelsPlugin {
    fn build(&self, app: &mut App) {
        if app.world().contains_resource::<AssetServer>() {
            if app
                .world()
                .contains_resource::<Messages<AssetEvent<Image>>>()
            {
                app.add_systems(
                    PostUpdate,
                    prepare_embedded_gltf_images.after(bevy::asset::AssetEventSystems),
                );
            }
            // `init_asset` replaces the asset storage and its handle allocator. The
            // default Bevy plugins already register these types, so reinitializing
            // them would invalidate handles created during renderer startup.
            if !app.world().contains_resource::<Assets<Shader>>() {
                app.init_asset::<Shader>();
            }
            if !app.world().contains_resource::<Assets<Mesh>>() {
                app.init_asset::<Mesh>();
            }
            if !app.world().contains_resource::<Assets<StandardMaterial>>() {
                app.init_asset::<StandardMaterial>();
            }
            load_internal_asset!(
                app,
                CLIPPING_SHADER_HANDLE,
                "clipping.wesl",
                Shader::from_wesl
            );
            load_internal_asset!(
                app,
                CLIPPING_PREPASS_SHADER_HANDLE,
                "clipping_prepass.wesl",
                Shader::from_wesl
            );
            app.add_plugins(MaterialPlugin::<ClippableStandardMaterial>::default());
        } else {
            app.init_resource::<Assets<Mesh>>()
                .init_resource::<Assets<StandardMaterial>>()
                .init_resource::<Assets<ClippableStandardMaterial>>();
        }

        app.init_resource::<ModelsMeshCache>()
            .init_resource::<RoomCullingState>()
            .init_resource::<Map3dBorderFlowTexture>()
            .add_observer(on_gltf_world_instance_ready)
            .add_systems(
                Update,
                (
                    poll_pending_gltf_models,
                    tick_gltf_preheat_warmup.after(poll_pending_gltf_models),
                    poll_pending_instanced_meshes,
                    resolve_pending_map3d_dem_meshes,
                    update_billboards,
                    update_lod_distance_culling,
                    sync_clipping_planes,
                    update_room_culling.after(update_lod_distance_culling),
                    update_map3d_region_interaction_visuals,
                    (update_map3d_ripple_batches, update_map3d_batch_lift_sync)
                        .after(update_map3d_region_interaction_visuals)
                        .after(resolve_pending_map3d_dem_meshes),
                    step_state_transform_tweens,
                ),
            )
            .add_systems(
                PostUpdate,
                (
                    step_model_rigid_bodies.before(TransformSystems::Propagate),
                    sync_follow_mesh_targets.before(TransformSystems::Propagate),
                    sync_state_tween_world_bounds.after(TransformSystems::Propagate),
                    sync_gltf_world_bounds.after(TransformSystems::Propagate),
                ),
            );
    }
}

fn is_embedded_gltf_texture(path: &bevy::asset::AssetPath<'_>) -> bool {
    path.source().as_str() == Some("mem")
        && matches!(
            path.path().extension().and_then(|ext| ext.to_str()),
            Some("glb" | "gltf")
        )
        && path
            .label()
            .and_then(|label| label.strip_prefix("Texture"))
            .is_some_and(|index| index.parse::<usize>().is_ok())
}

// Embedded textures can reach GPU extraction a frame before their model instance
// is ready. At that point RENDER_WORLD images no longer have CPU pixels. Process
// the original image event so the first upload already includes the mip chain.
fn prepare_embedded_gltf_images(
    mut events: MessageReader<AssetEvent<Image>>,
    server: Res<AssetServer>,
    mut images: ResMut<Assets<Image>>,
) {
    for event in events.read() {
        let (AssetEvent::Added { id } | AssetEvent::Modified { id }) = *event else {
            continue;
        };
        let Some(path) = server.get_path(id) else {
            continue;
        };
        if !is_embedded_gltf_texture(&path) {
            continue;
        }
        // The pending Added/Modified event covers this mutation. A second
        // Modified event would re-upload an image whose data was just consumed.
        if let Some(image) = images.get_mut_untracked(id) {
            crate::asset_hub::ensure_image_mip_chain_and_anisotropy(image, 8);
        }
    }
}

/// Returns default `tobj` OBJ loader options configured for GPU-ready triangulated single-index meshes.
#[must_use]
pub fn default_obj_load_options() -> tobj::LoadOptions {
    tobj::LoadOptions {
        single_index: true,
        triangulate: true,
        ..tobj::LoadOptions::default()
    }
}

fn find_map3d_root_for_node<'a>(
    node: &'a TwinSceneNode,
    nodes: &'a [TwinSceneNode],
) -> Option<&'a TwinSceneNode> {
    let mut cur = node;
    for _ in 0..16 {
        if matches!(
            cur.extra_props.get("isMap3d"),
            Some(TwinPropValue::Bool(true))
        ) {
            return Some(cur);
        }
        let pid = cur.parent_id.as_deref().filter(|p| *p != cur.id)?;
        cur = nodes.iter().find(|n| n.id == pid)?;
    }
    None
}

fn is_map3d_region_subgroup(node: &TwinSceneNode, nodes: &[TwinSceneNode]) -> bool {
    node.kind == TwinNodeKind::TransformGroup
        && matches!(
            node.extra_props.get("isMap3dChild"),
            Some(TwinPropValue::Bool(true))
        )
        && node.extra_props.contains_key("mapSubRegionName")
        && node
            .parent_id
            .as_deref()
            .and_then(|pid| nodes.iter().find(|n| n.id == pid))
            .is_some_and(|p| p.extra_props.contains_key("mapSubRegionName"))
}

type Map3dRegionVisualPartItem<'a> = (
    &'a mut Map3dRegionVisualPart,
    Option<&'a MeshMaterial3d<PbrExtendedMaterial>>,
    Option<&'a MeshMaterial3d<StandardMaterial>>,
);

type Map3dRegionRippleItem<'a> = (
    &'a mut Transform,
    &'a mut Map3dRegionRippleAnim,
    Option<&'a MeshMaterial3d<StandardMaterial>>,
);

type Map3dAnimGroupItem<'a> = (&'a mut Transform, &'a mut Map3dRegionAnimGroup);
type Map3dAnimGroupFilter = (Without<Map3dRegionRippleAnim>, Without<Map3dHoloBaseSpin>);
type Map3dRippleFilter = (Without<Map3dRegionAnimGroup>, Without<Map3dHoloBaseSpin>);
type Map3dHoloSpinItem<'a> = (&'a mut Transform, &'a Map3dHoloBaseSpin);
type Map3dHoloSpinFilter = (
    Without<Map3dRegionAnimGroup>,
    Without<Map3dRegionRippleAnim>,
);

/// Smoothly animates 3D map region hover/selection Y-lift, pulsing concentric ripple rings,
/// holographic compass base rotation, flowing border energy shimmer, and luminous border glow /
/// Fresnel rim highlights in place without triggering scene rebuilds.
#[allow(clippy::too_many_arguments)]
pub fn update_map3d_region_interaction_visuals(
    time: Option<Res<Time>>,
    registry: Option<Res<NodeVisualRegistry>>,
    mut pbr_ext_mats: Option<ResMut<Assets<PbrExtendedMaterial>>>,
    mut std_mats: Option<ResMut<Assets<StandardMaterial>>>,
    mut images: Option<ResMut<Assets<Image>>>,
    mut flow_tex: Option<ResMut<Map3dBorderFlowTexture>>,
    mut anim_groups: Query<Map3dAnimGroupItem<'_>, Map3dAnimGroupFilter>,
    mut ripples: Query<Map3dRegionRippleItem<'_>, Map3dRippleFilter>,
    mut holo_bases: Query<Map3dHoloSpinItem<'_>, Map3dHoloSpinFilter>,
    mut visual_parts: Query<Map3dRegionVisualPartItem<'_>>,
) {
    let dt = time
        .as_deref()
        .map_or(1.0 / 60.0, |t| t.delta_secs())
        .clamp(0.0, 0.1);
    let elapsed = time.as_deref().map_or(0.0, |t| t.elapsed_secs());

    for (mut tf, spin) in &mut holo_bases {
        if spin.speed_rad > 1e-4 {
            tf.rotate_y(dt * spin.speed_rad);
        }
    }

    for (mut tf, mut ripple, std_handle) in &mut ripples {
        ripple.phase = (ripple.phase + dt * ripple.speed.max(0.05)).rem_euclid(1.0);
        let p = ripple.phase;
        let eased = 1.0 - (1.0 - p).powi(2);
        let scale =
            ripple.base_scale.max(0.05) * (0.35 + (ripple.max_scale.max(1.0) - 0.35) * eased);
        tf.scale.x = scale;
        tf.scale.z = scale;
        let alpha = (1.0 - p).clamp(0.0, 1.0).powf(1.45) * 0.88;
        if let Some(std_h) = std_handle
            && let Some(mats) = std_mats.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&std_h.0)
        {
            let lin = ripple.base_color.to_linear();
            mat.base_color = ripple.base_color.with_alpha(alpha);
            mat.emissive = LinearRgba::new(
                lin.red * 2.4 * alpha,
                lin.green * 2.4 * alpha,
                lin.blue * 2.4 * alpha,
                1.0,
            );
        }
    }

    // Lazily allocate the single shared 256-byte border flow texture only when at least one border requests it.
    let mut cached_flow_handle: Option<Handle<Image>> = None;
    for (mut part, _, std_handle) in &mut visual_parts {
        if part.part != "border" || part.border_flow_speed <= 0.0 {
            continue;
        }
        let Some(std_h) = std_handle else {
            continue;
        };
        if !part.border_flow_bound {
            if cached_flow_handle.is_none()
                && let (Some(ft), Some(imgs)) = (flow_tex.as_deref_mut(), images.as_deref_mut())
            {
                let h =
                    ft.0.get_or_insert_with(|| imgs.add(build_map3d_border_flow_image()))
                        .clone();
                cached_flow_handle = Some(h);
            }
            if let (Some(tex_h), Some(mats)) =
                (cached_flow_handle.as_ref(), std_mats.as_deref_mut())
                && let Some(mut mat) = mats.get_mut(&std_h.0)
            {
                mat.base_color_texture = Some(tex_h.clone());
                part.border_flow_bound = true;
            }
        }
        if let Some(mats) = std_mats.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&std_h.0)
        {
            let scroll = -(elapsed * part.border_flow_speed).rem_euclid(1.0);
            mat.uv_transform = Affine2::from_scale_angle_translation(
                Vec2::new(1.0, 0.35),
                0.0,
                Vec2::new(0.0, scroll),
            );
        }
    }

    let Some(registry) = registry.as_deref() else {
        return;
    };
    let damp = 1.0 - (-14.0_f32 * dt).exp();

    for (mut tf, mut anim) in &mut anim_groups {
        let target_lift = if let Some(snap) = registry.slot_interaction(anim.slot)
            && !snap.is_editor
            && anim.interactive
        {
            let is_sel = snap.selected_ids.iter().any(|id| id == &anim.node_id);
            let is_hov = !is_sel && snap.hovered_id.as_deref() == Some(anim.node_id.as_str());
            if is_sel {
                anim.select_lift
            } else if is_hov {
                anim.hover_lift
            } else {
                0.0
            }
        } else {
            0.0
        };
        let delta = target_lift - anim.current_lift;
        if delta.abs() <= 1e-4 {
            if anim.current_lift != target_lift {
                anim.current_lift = target_lift;
                tf.translation.y = anim.base_y + anim.current_lift;
            }
        } else {
            anim.current_lift += delta * damp;
            tf.translation.y = anim.base_y + anim.current_lift;
        }
    }

    for (mut part, pbr_handle, std_handle) in &mut visual_parts {
        let Some(snap) = registry.slot_interaction(part.slot) else {
            continue;
        };
        let is_sel = snap
            .selected_ids
            .iter()
            .any(|id| id == &part.node_id || id == &part.region_group_id);
        let is_hov = !is_sel
            && snap
                .hovered_id
                .as_deref()
                .is_some_and(|h| h == part.node_id || h == part.region_group_id);
        let allow_hl = snap.is_editor || part.highlight_on_pick;
        let next_state: u8 = if !allow_hl {
            0
        } else if is_sel {
            2
        } else if is_hov {
            1
        } else {
            0
        };
        let mat_kind: u8 = if pbr_handle.is_some() {
            1
        } else if std_handle.is_some() {
            2
        } else {
            0
        };
        if next_state == part.applied_state && mat_kind == part.applied_mat_kind {
            continue;
        }
        part.applied_state = next_state;
        part.applied_mat_kind = mat_kind;

        let hl_color = part
            .highlight_color
            .unwrap_or_else(|| Color::srgb(0.22, 0.78, 1.0));
        let hl_lin = hl_color.to_linear();

        if part.part == "border" {
            if let Some(std_h) = std_handle
                && let Some(mats) = std_mats.as_deref_mut()
                && let Some(mut mat) = mats.get_mut(&std_h.0)
            {
                match next_state {
                    2 => {
                        mat.base_color = hl_color;
                        mat.emissive = LinearRgba::new(
                            hl_lin.red * 4.2,
                            hl_lin.green * 4.2,
                            hl_lin.blue * 4.2,
                            1.0,
                        );
                    }
                    1 => {
                        mat.base_color = hl_color;
                        mat.emissive = LinearRgba::new(
                            hl_lin.red * 2.4,
                            hl_lin.green * 2.4,
                            hl_lin.blue * 2.4,
                            1.0,
                        );
                    }
                    _ => {
                        mat.base_color = part.base_color;
                        mat.emissive = part.base_emissive;
                    }
                }
            }
            continue;
        }

        if let Some(pbr_h) = pbr_handle
            && let Some(mats) = pbr_ext_mats.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&pbr_h.0)
        {
            // Keep side cliff walls subtle on hover/select so grazing horizontal normals preserve
            // stratified rock/crystal shading instead of flooding solid highlight color.
            let rim = if part.part == "side" {
                match next_state {
                    2 => 0.16_f32,
                    1 => 0.08_f32,
                    _ => 0.0_f32,
                }
            } else {
                match next_state {
                    2 => 1.0_f32,
                    1 => 0.55_f32,
                    _ => 0.0_f32,
                }
            };
            mat.extension.uniforms.ao_bake_params.x = rim;
            if next_state > 0 {
                mat.extension.uniforms.highlight_color = if let Some(custom) = part.highlight_color
                {
                    let lin = custom.to_linear();
                    Vec4::new(lin.red, lin.green, lin.blue, 1.0)
                } else {
                    Vec4::ZERO
                };
            }
        } else if let Some(std_h) = std_handle
            && let Some(mats) = std_mats.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&std_h.0)
        {
            match next_state {
                2 => {
                    mat.emissive = LinearRgba::new(
                        part.base_emissive.red + hl_lin.red * 0.45,
                        part.base_emissive.green + hl_lin.green * 0.45,
                        part.base_emissive.blue + hl_lin.blue * 0.45,
                        1.0,
                    );
                }
                1 => {
                    mat.emissive = LinearRgba::new(
                        part.base_emissive.red + hl_lin.red * 0.22,
                        part.base_emissive.green + hl_lin.green * 0.22,
                        part.base_emissive.blue + hl_lin.blue * 0.22,
                        1.0,
                    );
                }
                _ => {
                    mat.emissive = part.base_emissive;
                }
            }
        }
    }
}

fn spawn_transform_group_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let mut local_transform = ctx.local_transform;
    local_transform.scale = sanitized_node_scale(ctx.node.scale);

    let clip_cfg = resolve_valid_transform_group_clipping(ctx.node, &ctx.twin_doc.nodes);
    let gis_folder_hidden = crate::gis::is_gis_layer_folder_node(ctx.node)
        && (!ctx.node.visible
            || !crate::node_props::prop_bool(ctx.node, &["enable", "enabled"], true));
    let visibility = if gis_folder_hidden
        || clip_cfg
            .as_ref()
            .and_then(|cfg| cfg.cutter_opacity)
            .is_some_and(|op| op <= 0.001)
    {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };

    // E5: TransformGroup is strictly a hierarchy container and MUST NEVER receive ClipLeafTarget.
    let mut ecmd = ctx.commands.spawn((
        local_transform,
        visibility,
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
    let transition_sec =
        prop_f32_opt(ctx.node, &["stateTransitionSec", "state-transition-sec"]).unwrap_or(0.0);
    if transition_sec.is_finite() && transition_sec > 0.0 {
        ecmd.insert(StateTransformTween {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            start_pos: local_transform.translation,
            start_rot: local_transform.rotation,
            start_scale: local_transform.scale,
            target_pos: local_transform.translation,
            target_rot: local_transform.rotation,
            target_scale: local_transform.scale,
            elapsed_sec: transition_sec,
            duration_sec: transition_sec,
            bounds_dirty: false,
        });
    }
    let billboard = resolve_billboard_mode(ctx.node, TwinFaceCameraMode::None);
    if billboard != TwinFaceCameraMode::None {
        ecmd.insert(BillboardMode {
            slot: ctx.slot,
            mode: billboard,
        });
    }
    if let Some(phys) = parse_model_physics_body(
        ctx.slot,
        ctx.node,
        local_transform.translation,
        local_transform.scale,
        ctx.selected
            || ctx
                .visual_registry
                .is_selected_in_editor(ctx.slot, &ctx.node.id),
    ) {
        ecmd.insert(phys);
    }
    if is_map3d_region_subgroup(ctx.node, &ctx.twin_doc.nodes) {
        let map_root = find_map3d_root_for_node(ctx.node, &ctx.twin_doc.nodes);
        let explicit_hover = prop_f32_opt(ctx.node, &["hoverLift"])
            .or_else(|| map_root.and_then(|r| prop_f32_opt(r, &["hoverLift"])));
        let explicit_select = prop_f32_opt(ctx.node, &["selectLift"])
            .or_else(|| map_root.and_then(|r| prop_f32_opt(r, &["selectLift"])));
        let interactive = ctx.node.selectable
            || ctx.node.highlight_on_pick
            || map_root.is_some_and(|r| r.selectable || r.highlight_on_pick)
            || explicit_hover.is_some_and(|v| v > 0.0)
            || explicit_select.is_some_and(|v| v > 0.0);
        let hover_lift = explicit_hover.unwrap_or(0.035).clamp(0.0, 1.5);
        let select_lift = explicit_select.unwrap_or(0.075).clamp(0.0, 1.5);
        ecmd.insert(Map3dRegionAnimGroup {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            base_y: local_transform.translation.y,
            current_lift: 0.0,
            hover_lift,
            select_lift,
            interactive,
        });
    }
    if let Some(cfg) = &clip_cfg {
        ecmd.insert(ClipPlaneCutter {
            slot: ctx.slot,
            target_node_id: cfg.target_node_id.clone(),
            local_normal: cfg.local_normal,
            local_offset: cfg.local_offset,
        });
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);

    let is_water_producer = matches!(
        ctx.node
            .extra_props
            .get("kitPieceType")
            .or_else(|| ctx.node.extra_props.get("pieceType")),
        Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("water-producer")
    );
    if is_water_producer
        || ctx.node.frustum_check
        || ctx.node.distance_check.as_ref().is_some_and(|d| d.enabled)
    {
        let size = if is_water_producer {
            let (w, d) = match ctx.node.extra_props.get("water-produce-range-size") {
                Some(TwinPropValue::FloatList(v)) if v.len() >= 2 => {
                    ((v[0] as f32).abs().max(0.25), (v[1] as f32).abs().max(0.25))
                }
                _ => (10.0, 10.0),
            };
            let scale = ctx.world_transform.scale.abs();
            [
                (w * scale.x).max(0.25),
                (1.0 * scale.y).max(0.25),
                (d * scale.z).max(0.25),
            ]
        } else {
            let scale = ctx.world_transform.scale.abs();
            [scale.x.max(0.25), scale.y.max(0.25), scale.z.max(0.25)]
        };
        ctx.visual_registry.set_world_bounds(
            ctx.slot,
            &ctx.node.id,
            crate::registry::NodeWorldBounds {
                center: ctx.world_transform.translation.into(),
                size,
            },
        );
    }

    if let Some(cfg) = clip_cfg
        && let Some(op) = cfg.cutter_opacity
        && op > 0.001
    {
        let indicator_mesh = ctx
            .meshes
            .add(Plane3d::new(cfg.local_normal, Vec2::splat(2.0)));
        let indicator_mat = ctx.materials.add(StandardMaterial {
            base_color: Color::srgba(0.25, 0.78, 1.0, op),
            alpha_mode: AlphaMode::Blend,
            double_sided: true,
            cull_mode: None,
            unlit: true,
            ..default()
        });
        let child = ctx
            .commands
            .spawn((
                Mesh3d(indicator_mesh),
                MeshMaterial3d(indicator_mat.clone()),
                Transform::from_translation(cfg.local_normal * cfg.local_offset),
                Visibility::Inherited,
                ctx.render_layer.clone(),
                NotShadowCaster,
                NotShadowReceiver,
                ChildOf(entity),
                TwinSceneEntity {
                    slot: ctx.slot,
                    layer_id: ctx.node.id.clone(),
                    is_root: false,
                },
            ))
            .id();
        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, indicator_mat);
    }
}

/// Spawns `TransformGroup`, `GltfModel`, `Primitive`, `InstancedMesh`, and `ParametricLine` nodes.
pub fn spawn_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    match ctx.node.kind {
        TwinNodeKind::TransformGroup => {
            spawn_transform_group_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::GltfModel => {
            spawn_gltf_model_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Primitive => {
            spawn_primitive_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::InstancedMesh => {
            spawn_instanced_mesh_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::ParametricLine => {
            spawn_parametric_line_node(ctx);
            NodeSpawnOutcome::Handled
        }
        _ => NodeSpawnOutcome::FallbackProxy,
    }
}

#[cfg(test)]
mod tests {
    use super::{ClipLeafTarget, ClipPlaneCutter, ModelsPlugin, spawn_node};
    use crate::{
        asset_hub::BinaryAssetHub,
        env::SlotSurfaceModifiers,
        registry::NodeVisualRegistry,
        scene3d::{NodeSpawnContext, NodeSpawnOutcome},
    };
    use bevy::{camera::visibility::RenderLayers, prelude::*};
    use digitaltwin_scene::{
        TwinFaceCameraMode, TwinNodeKind, TwinNodePayload, TwinPrimitiveShape, TwinPropValue,
        TwinSceneDocument, TwinSceneNode,
    };
    use bevy::platform::collections::HashMap;

    #[test]
    fn spawn_node_handles_all_five_m31_kinds_and_enforces_e5_leaf_only() {
        let mut world = World::new();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<StandardMaterial>>();
        world.init_resource::<BinaryAssetHub>();
        world.init_resource::<NodeVisualRegistry>();

        let twin_doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();

        let group_node = TwinSceneNode {
            id: "grp-1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            scale: [-1.0, 2.0, 1.0],
            ..TwinSceneNode::default()
        };
        let mut cutter_node = TwinSceneNode {
            id: "cutter-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            opacity: 0.0,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 1.0,
                hemisphere_ratio: 1.0,
                width: 50.0,
                height: 1.0,
                depth: 50.0,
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
                clipping_target_id: Some("leaf-box".to_owned()),
            }),
            ..TwinSceneNode::default()
        };
        cutter_node
            .extra_props
            .insert("clippingEnabled".to_owned(), TwinPropValue::Bool(true));
        let leaf_node = TwinSceneNode {
            id: "leaf-box".to_owned(),
            kind: TwinNodeKind::Primitive,
            scale: [2.0, 3.0, 4.0],
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 1.0,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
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
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };

        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut visual_registry = NodeVisualRegistry::default();
        let mut queue = bevy::ecs::world::CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            for node in [&group_node, &cutter_node, &leaf_node] {
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
                    node,
                    twin_doc: &twin_doc,
                    material_map: &mat_map,
                    parent_entity: None,
                    local_transform: Transform::IDENTITY,
                    world_transform: Transform::IDENTITY,
                    is_night: false,
                    plot_scale: 1.0,
                    weather_mods: SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut materials,
                    binary_hub: None,
                    visual_registry: &mut visual_registry,
                    fx_diagnostics: None,
                };
                assert_eq!(spawn_node(&mut ctx), NodeSpawnOutcome::Handled);
            }
        }
        queue.apply(&mut world);

        let grp_e = visual_registry
            .get(0, "grp-1")
            .expect("grp")
            .root_entity
            .expect("e");
        assert!(world.entity(grp_e).get::<ClipLeafTarget>().is_none());

        let cut_e = visual_registry
            .get(0, "cutter-1")
            .expect("cutter")
            .root_entity
            .expect("e");
        assert!(world.entity(cut_e).get::<ClipPlaneCutter>().is_some());
        assert_eq!(
            *world.entity(cut_e).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );

        let leaf_e = visual_registry
            .get(0, "leaf-box")
            .expect("leaf")
            .root_entity
            .expect("e");
        assert!(world.entity(leaf_e).get::<ClipLeafTarget>().is_some());
        assert_eq!(
            world.entity(leaf_e).get::<Transform>().expect("tf").scale,
            Vec3::new(2.0, 3.0, 4.0)
        );
    }

    #[test]
    fn mip_preparation_only_targets_embedded_model_textures() {
        use bevy::{asset::AssetPath, gltf::GltfAssetLabel};

        for path in ["mem://models/plant.glb", "mem://models/plant.gltf"] {
            let texture = GltfAssetLabel::Texture(12).from_asset(path);
            assert!(super::is_embedded_gltf_texture(&texture));
        }
        for path in [
            "mem://models/plant.glb#Material1",
            "mem://models/plant.glb#TextureData",
            "mem://models/plant.png#Texture2",
            "mem://models/plant.png",
            "other://plant.glb#Texture0",
        ] {
            assert!(
                !super::is_embedded_gltf_texture(&AssetPath::parse(path)),
                "{path}"
            );
        }
    }

    #[test]
    fn models_plugin_registers_in_minimal_app() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<Shader>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<bevy::gltf::Gltf>();
        app.init_asset::<bevy::gltf::GltfMesh>();
        let shader = app
            .world_mut()
            .resource_mut::<Assets<Shader>>()
            .add(Shader::from_wesl("", "existing.wesl"));
        let mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::default()));
        let material = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        app.add_plugins(ModelsPlugin);

        assert!(app.world().resource::<Assets<Shader>>().contains(&shader));
        assert!(app.world().resource::<Assets<Mesh>>().contains(&mesh));
        assert!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .contains(&material)
        );
    }

    #[test]
    fn transform_group_clipping_plane_targets_leaf_mesh_and_rejects_group_e5() {
        let mut world = World::new();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<StandardMaterial>>();
        world.init_resource::<BinaryAssetHub>();
        world.init_resource::<NodeVisualRegistry>();

        let group_target = TwinSceneNode {
            id: "assembly-root".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        let leaf_housing = TwinSceneNode {
            id: "leaf-housing".to_owned(),
            kind: TwinNodeKind::Primitive,
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Cylinder,
                radius: 1.1,
                hemisphere_ratio: 1.0,
                width: 2.2,
                height: 2.4,
                depth: 2.2,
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
        };
        let mut valid_clip_group = TwinSceneNode {
            id: "clip-plane-valid".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        valid_clip_group
            .extra_props
            .insert("clippingPlane".to_owned(), TwinPropValue::Bool(true));
        valid_clip_group.extra_props.insert(
            "targetId".to_owned(),
            TwinPropValue::Str("leaf-housing".to_owned()),
        );
        valid_clip_group
            .extra_props
            .insert("cutterOpacity".to_owned(), TwinPropValue::Float(0.0));
        valid_clip_group
            .extra_props
            .insert("offset".to_owned(), TwinPropValue::Float(0.25));

        let mut invalid_clip_group = TwinSceneNode {
            id: "clip-plane-invalid".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        invalid_clip_group
            .extra_props
            .insert("clippingPlane".to_owned(), TwinPropValue::Bool(true));
        invalid_clip_group.extra_props.insert(
            "clippingTargetId".to_owned(),
            TwinPropValue::Str("assembly-root".to_owned()),
        );

        let twin_doc = TwinSceneDocument {
            nodes: vec![
                group_target.clone(),
                leaf_housing.clone(),
                valid_clip_group.clone(),
                invalid_clip_group.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut visual_registry = NodeVisualRegistry::default();
        let mut queue = bevy::ecs::world::CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            for node in [
                &group_target,
                &leaf_housing,
                &valid_clip_group,
                &invalid_clip_group,
            ] {
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
                    node,
                    twin_doc: &twin_doc,
                    material_map: &mat_map,
                    parent_entity: None,
                    local_transform: Transform::IDENTITY,
                    world_transform: Transform::IDENTITY,
                    is_night: false,
                    plot_scale: 1.0,
                    weather_mods: SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut materials,
                    binary_hub: None,
                    visual_registry: &mut visual_registry,
                    fx_diagnostics: None,
                };
                assert_eq!(spawn_node(&mut ctx), NodeSpawnOutcome::Handled);
            }
        }
        queue.apply(&mut world);

        let valid_e = visual_registry
            .get(0, "clip-plane-valid")
            .and_then(|r| r.root_entity)
            .expect("valid clip group root");
        assert!(world.entity(valid_e).get::<ClipLeafTarget>().is_none());
        let cutter = world
            .entity(valid_e)
            .get::<ClipPlaneCutter>()
            .expect("ClipPlaneCutter must attach to valid TransformGroup cutter");
        assert_eq!(cutter.target_node_id, "leaf-housing");
        assert_eq!(cutter.local_normal, Vec3::X);
        assert!((cutter.local_offset - 0.25).abs() < 1e-5);
        assert_eq!(
            *world.entity(valid_e).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );

        let invalid_e = visual_registry
            .get(0, "clip-plane-invalid")
            .and_then(|r| r.root_entity)
            .expect("invalid clip group root");
        assert!(world.entity(invalid_e).get::<ClipLeafTarget>().is_none());
        assert!(
            world.entity(invalid_e).get::<ClipPlaneCutter>().is_none(),
            "E5 must reject TransformGroup target on clippingPlane TransformGroup"
        );
    }

    #[test]
    fn map3d_region_interaction_visuals_animates_lift_and_boosts_border_glow_in_place() {
        use super::PbrExtendedMaterial;
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            std::time::Duration::from_millis(16),
        ));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<PbrExtendedMaterial>::default());

        let border_mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: Color::srgb(1.0, 0.9, 0.6),
                emissive: LinearRgba::BLACK,
                ..default()
            });
        let pbr_ext_handle = app
            .world_mut()
            .resource_mut::<Assets<PbrExtendedMaterial>>()
            .add(PbrExtendedMaterial {
                base: StandardMaterial::default(),
                extension: crate::materials::pbr_ext::PbrSurfaceExtension::default(),
            });

        let grp_e = app
            .world_mut()
            .spawn((
                Transform::from_xyz(-2.0, 0.0, 0.0),
                super::Map3dRegionAnimGroup {
                    slot: 0,
                    node_id: "grp-urumqi".into(),
                    base_y: 0.0,
                    current_lift: 0.0,
                    hover_lift: 0.04,
                    select_lift: 0.08,
                    interactive: true,
                },
            ))
            .id();
        app.world_mut().spawn((
            MeshMaterial3d(border_mat_handle.clone()),
            super::Map3dRegionVisualPart {
                slot: 0,
                node_id: "border-urumqi".into(),
                region_group_id: "grp-urumqi".into(),
                part: "border".into(),
                base_color: Color::srgb(1.0, 0.9, 0.6),
                base_emissive: LinearRgba::BLACK,
                highlight_on_pick: true,
                highlight_color: Some(Color::srgb(0.0, 1.0, 1.0)),
                border_flow_speed: 0.0,
                border_flow_bound: false,
                applied_state: u8::MAX,
                applied_mat_kind: 0,
            },
        ));
        app.world_mut().spawn((
            MeshMaterial3d(pbr_ext_handle.clone()),
            super::Map3dRegionVisualPart {
                slot: 0,
                node_id: "surf-urumqi".into(),
                region_group_id: "grp-urumqi".into(),
                part: "surface".into(),
                base_color: Color::WHITE,
                base_emissive: LinearRgba::BLACK,
                highlight_on_pick: true,
                highlight_color: Some(Color::srgb(0.0, 1.0, 1.0)),
                border_flow_speed: 0.0,
                border_flow_bound: false,
                applied_state: u8::MAX,
                applied_mat_kind: 0,
            },
        ));

        // 1. Runtime hover lifts region slightly and activates medium glow + rim (0.55).
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], Some("grp-urumqi".into()), false);
        for _ in 0..8 {
            app.world_mut()
                .resource_mut::<Time>()
                .advance_by(std::time::Duration::from_millis(16));
            app.update();
        }
        let hover_y = app
            .world()
            .entity(grp_e)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(hover_y > 0.005 && hover_y <= 0.041, "hover_y={hover_y}");
        let surf_mat = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&pbr_ext_handle)
            .unwrap();
        assert!((surf_mat.extension.uniforms.ao_bake_params.x - 0.55).abs() < 1e-4);
        let bmat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&border_mat_handle)
            .unwrap();
        assert!(bmat.emissive.blue > 1.5, "border should glow on hover");

        // 2. Runtime select lifts higher toward 0.08, boosts rim to 1.0 and border glow to 4.2x.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &["grp-urumqi".into()], None, false);
        for _ in 0..16 {
            app.world_mut()
                .resource_mut::<Time>()
                .advance_by(std::time::Duration::from_millis(16));
            app.update();
        }
        let sel_y = app
            .world()
            .entity(grp_e)
            .get::<Transform>()
            .unwrap()
            .translation
            .y;
        assert!(sel_y > hover_y && sel_y <= 0.081, "sel_y={sel_y}");
        let surf_mat_sel = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&pbr_ext_handle)
            .unwrap();
        assert!((surf_mat_sel.extension.uniforms.ao_bake_params.x - 1.0).abs() < 1e-4);
        let bmat_sel = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&border_mat_handle)
            .unwrap();
        assert!(
            bmat_sel.emissive.blue > 3.5,
            "border should surge glow on select"
        );

        // 3. Deselect restores border emissive to black & rim to 0.0.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        let surf_mat_idle = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&pbr_ext_handle)
            .unwrap();
        assert_eq!(surf_mat_idle.extension.uniforms.ao_bake_params.x, 0.0);
        let bmat_idle = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&border_mat_handle)
            .unwrap();
        assert_eq!(bmat_idle.emissive, LinearRgba::BLACK);
    }

    #[test]
    fn map3d_ripple_ring_mesh_and_60fps_animation_expand_and_fade() {
        let ring = super::build_ripple_ring_mesh(0.75, 0.5, 32);
        assert!(ring.count_vertices() >= 64);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            std::time::Duration::from_millis(50),
        ));
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, super::update_map3d_region_interaction_visuals);

        let ripple_color = Color::srgb(0.98, 0.75, 0.14);
        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: ripple_color.with_alpha(0.85),
                unlit: true,
                alpha_mode: AlphaMode::Blend,
                ..default()
            });

        let ripple_e = app
            .world_mut()
            .spawn((
                Transform::default(),
                MeshMaterial3d(mat_handle.clone()),
                super::Map3dRegionRippleAnim {
                    base_scale: 1.0,
                    max_scale: 3.4,
                    phase: 0.0,
                    speed: 0.8,
                    base_color: ripple_color,
                },
            ))
            .id();

        app.update();
        let s1 = app
            .world()
            .entity(ripple_e)
            .get::<Transform>()
            .unwrap()
            .scale
            .x;
        let a1 = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handle)
            .unwrap()
            .base_color
            .alpha();

        for _ in 0..8 {
            app.update();
        }
        let s2 = app
            .world()
            .entity(ripple_e)
            .get::<Transform>()
            .unwrap()
            .scale
            .x;
        let a2 = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handle)
            .unwrap()
            .base_color
            .alpha();

        assert!(
            s2 > s1,
            "ripple must expand horizontally over time ({s1} -> {s2})"
        );
        assert!(
            a2 < a1,
            "ripple alpha must smoothly fade as it expands ({a1} -> {a2})"
        );
    }

    #[test]
    fn map3d_flagship_perf_meshes_poi_heatmap_gradient_bar_holo_spin_and_border_flow() {
        // 1. Batched Geo POI mesh merges N POIs into 1 mesh with vertex colors.
        let poi_mesh = super::build_map3d_poi_batch_mesh(&[
            0.0, 0.5, 0.0, 1.0, 0.2, 0.2, 1.0, 2.0, 0.5, -1.0, 0.1, 0.8, 1.0, 0.7,
        ]);
        assert!(poi_mesh.count_vertices() >= 48);
        assert!(poi_mesh.attribute(Mesh::ATTRIBUTE_COLOR).is_some());

        // 2. DEM-conformed heatmap clips cleanly inside polygon with vertex colors.
        let ring = vec![[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]];
        let heat_mesh = super::primitives::build_map3d_heatmap_mesh_with_dem_ref(
            &[ring],
            &[0.0, 0.0, 1.0, 1.0, 1.0, 0.6],
            1.6,
            0.8,
            0.08,
            0.05,
            None,
            None,
        );
        assert!(heat_mesh.count_vertices() >= 2401);
        assert!(heat_mesh.attribute(Mesh::ATTRIBUTE_COLOR).is_some());

        // 3. Single-draw-call batched gradient bars + ripple-batch + single gradient bar + holo base meshes.
        use bevy::camera::primitives::MeshAabb;
        let bar_batch = super::build_map3d_bar_batch_mesh(&[
            0.0, 0.2, 0.0, 0.16, 1.8, 0.22, 0.74, 0.97, 2.0, 0.2, -1.5, 0.16, 1.2, 0.96, 0.62, 0.04,
        ]);
        assert!(bar_batch.count_vertices() >= 180);
        assert!(bar_batch.attribute(Mesh::ATTRIBUTE_COLOR).is_some());
        let ripple_batch_t0 = super::build_map3d_ripple_batch_mesh(
            &[0.0, 0.1, 0.0, 0.28, 0.0, 1.5, 0.1, -1.0, 0.28, 0.5],
            0.0,
            3.4,
            0.8,
            Color::srgb(0.98, 0.75, 0.14),
        );
        let ripple_batch_t1 = super::build_map3d_ripple_batch_mesh(
            &[0.0, 0.1, 0.0, 0.28, 0.0, 1.5, 0.1, -1.0, 0.28, 0.5],
            0.4,
            3.4,
            0.8,
            Color::srgb(0.98, 0.75, 0.14),
        );
        assert_eq!(ripple_batch_t0.count_vertices(), 132);
        assert!(ripple_batch_t0.attribute(Mesh::ATTRIBUTE_COLOR).is_some());
        assert!(
            ripple_batch_t1.get_aabb().unwrap().half_extents.x
                != ripple_batch_t0.get_aabb().unwrap().half_extents.x,
            "batched ripple mesh must expand dynamically over elapsed time"
        );
        let side_strata = super::primitives::build_map3d_polygon_mesh(
            "side",
            &[[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]],
            0.22,
            0.0,
            1.0,
            1.0,
        );
        assert!(
            side_strata.attribute(Mesh::ATTRIBUTE_COLOR).is_some(),
            "3D map side cliff must include vertical stratified vertex-color gradient"
        );
        let grad_bar =
            super::build_map3d_gradient_bar_mesh(0.16, 1.8, 16, Color::srgb(0.2, 0.7, 1.0));
        assert!(grad_bar.attribute(Mesh::ATTRIBUTE_COLOR).is_some());
        let holo = super::build_map3d_holo_base_mesh(6.0, Color::srgb(0.2, 0.8, 1.0));
        assert!(holo.count_vertices() > 200);
        assert!(holo.attribute(Mesh::ATTRIBUTE_COLOR).is_some());

        // 4. Holo base spins at 60fps & border flow binds 1 shared texture and scrolls uv_transform.
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            std::time::Duration::from_millis(50),
        ));
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<super::Map3dBorderFlowTexture>();
        app.add_systems(Update, super::update_map3d_region_interaction_visuals);

        let holo_e = app
            .world_mut()
            .spawn((
                Transform::default(),
                super::Map3dHoloBaseSpin { speed_rad: 1.0 },
            ))
            .id();
        let border_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        app.world_mut().spawn((
            MeshMaterial3d(border_mat.clone()),
            super::Map3dRegionVisualPart {
                slot: 0,
                node_id: "b-flow".into(),
                region_group_id: "g-flow".into(),
                part: "border".into(),
                base_color: Color::WHITE,
                base_emissive: LinearRgba::BLACK,
                highlight_on_pick: true,
                highlight_color: None,
                border_flow_speed: 1.5,
                border_flow_bound: false,
                applied_state: u8::MAX,
                applied_mat_kind: 0,
            },
        ));

        app.update();
        app.update();
        let rot_after = app
            .world()
            .entity(holo_e)
            .get::<Transform>()
            .unwrap()
            .rotation;
        assert!(
            rot_after.angle_between(Quat::IDENTITY) > 0.04,
            "holo base must rotate smoothly"
        );
        let bmat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&border_mat)
            .unwrap();
        assert!(
            bmat.base_color_texture.is_some(),
            "shared border flow texture must bind"
        );
        assert!(
            bmat.uv_transform.translation.y < 0.0,
            "border flow UV must scroll"
        );

        // 5. 60fps Map3dBatchLiftSync shifts only the hovered/selected region's bar vertices in place.
        app.init_resource::<Assets<Mesh>>();
        app.add_systems(Update, super::update_map3d_batch_lift_sync);
        let synced_bar_handle =
            app.world_mut()
                .resource_mut::<Assets<Mesh>>()
                .add(super::build_map3d_bar_batch_mesh(&[
                    0.0, 0.2, 0.0, 0.16, 1.5, 0.2, 0.7, 1.0, 2.0, 0.2, 0.0, 0.16, 1.5, 0.9, 0.6,
                    0.1,
                ]));
        app.world_mut().spawn(super::Map3dRegionAnimGroup {
            slot: 0,
            node_id: "reg-lifted".into(),
            base_y: 0.0,
            current_lift: 0.12,
            hover_lift: 0.04,
            select_lift: 0.12,
            interactive: true,
        });
        app.world_mut().spawn((
            Mesh3d(synced_bar_handle.clone()),
            super::Map3dBatchLiftSync {
                slot: 0,
                region_node_ids: vec!["reg-lifted".into(), "reg-idle".into()],
                verts_per_item: 103,
                applied_lifts: vec![0.0, 0.0],
            },
        ));
        app.update();
        let lifted_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&synced_bar_handle)
            .unwrap();
        let Some(bevy::mesh::VertexAttributeValues::Float32x3(pos_after)) =
            lifted_mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("expected Float32x3 positions");
        };
        assert!(
            (pos_after[0][1] - (0.2 - 0.012 + 0.12)).abs() < 1e-3,
            "lifted region bar base must rise by +0.12m, got {}",
            pos_after[0][1]
        );
        assert!(
            (pos_after[103][1] - (0.2 - 0.012)).abs() < 1e-3,
            "idle region bar base must stay stationary, got {}",
            pos_after[103][1]
        );
    }

    #[test]
    fn sync_follow_mesh_targets_tracks_target_node_translation() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, TransformPlugin));
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(
            PostUpdate,
            super::sync_follow_mesh_targets.before(bevy::transform::TransformSystems::Propagate),
        );

        let target_e = app
            .world_mut()
            .spawn((
                Transform::from_xyz(6.0, 0.0, 0.0),
                GlobalTransform::default(),
            ))
            .id();
        let follower_e = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.0, 0.0, 0.0),
                GlobalTransform::default(),
                super::FollowMeshTarget {
                    slot: 0,
                    follower_id: "rock-11".to_owned(),
                    target_id: "cube-1".to_owned(),
                },
            ))
            .id();

        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .register_root(0, "cube-1", target_e);
        app.update();

        let follower_gt = app
            .world()
            .entity(follower_e)
            .get::<GlobalTransform>()
            .expect("follower GlobalTransform");
        assert!((follower_gt.translation().x - 6.0).abs() < 1e-4);
        assert!(follower_gt.translation().y.abs() < 1e-4);
        assert!(follower_gt.translation().z.abs() < 1e-4);
    }

    #[test]
    fn state_transform_tween_interpolates_and_updates_rotated_child_world_bounds() {
        use crate::registry::NodeTransformTarget;
        use bevy::platform::collections::HashMap;
        use std::time::Duration;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, TransformPlugin));
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_millis(100),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(Update, super::step_state_transform_tweens);
        app.add_systems(
            PostUpdate,
            super::sync_state_tween_world_bounds
                .after(bevy::transform::TransformSystems::Propagate),
        );

        let child_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(1.0, 2.0, 0.1));
        let root_e = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.0, 0.0, 0.0),
                GlobalTransform::default(),
                super::StateTransformTween {
                    slot: 0,
                    node_id: "door-pivot".to_owned(),
                    start_pos: Vec3::ZERO,
                    start_rot: Quat::IDENTITY,
                    start_scale: Vec3::ONE,
                    target_pos: Vec3::ZERO,
                    target_rot: Quat::IDENTITY,
                    target_scale: Vec3::ONE,
                    elapsed_sec: 0.5,
                    duration_sec: 0.5,
                    bounds_dirty: false,
                },
            ))
            .id();
        let leaf_e = app
            .world_mut()
            .spawn((
                Mesh3d(child_mesh),
                Transform::from_xyz(0.5, 1.0, 0.0),
                GlobalTransform::default(),
                ChildOf(root_e),
                super::TwinSceneEntity {
                    slot: 0,
                    layer_id: "door-leaf".to_owned(),
                    is_root: false,
                },
            ))
            .id();
        let _ = leaf_e;

        let open_rot = Quat::from_rotation_y(std::f32::consts::FRAC_PI_2);
        let mut targets = HashMap::new();
        targets.insert(
            "door-pivot".to_owned(),
            NodeTransformTarget {
                translation: Vec3::ZERO,
                rotation: open_rot,
                scale: Vec3::ONE,
                duration_sec: 0.5,
            },
        );
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_transform_targets(0, &targets);

        // First update runs dt=0; two more 100ms updates reach t=0.2/0.5 (smoothstep = 0.352 -> ~0.55 rad).
        app.update();
        app.update();
        app.update();
        let mid_rot = app
            .world()
            .entity(root_e)
            .get::<Transform>()
            .unwrap()
            .rotation;
        let mid_angle = mid_rot.angle_between(Quat::IDENTITY);
        assert!(
            mid_angle > 0.3 && mid_angle < 1.3,
            "expected intermediate tween rotation angle, got {mid_angle} rad"
        );

        // Four more 100ms updates finish the 0.5s tween cleanly.
        for _ in 0..4 {
            app.update();
        }
        let end_entity = app.world().entity(root_e);
        let end_rot = end_entity.get::<Transform>().unwrap().rotation;
        let end_tween = end_entity.get::<super::StateTransformTween>().unwrap();
        let angle_err = end_rot.angle_between(open_rot);
        assert!(
            angle_err < 2e-3 && (Vec4::from(end_rot) - Vec4::from(open_rot)).length() < 1e-5,
            "expected final rotation to match 90deg open target (angle_err={angle_err}, end_rot={end_rot:?}, open_rot={open_rot:?}, elapsed={}/{})",
            end_tween.elapsed_sec,
            end_tween.duration_sec
        );

        let reg = app.world().resource::<NodeVisualRegistry>();
        let leaf_bounds = reg
            .get(0, "door-leaf")
            .and_then(|r| r.world_bounds)
            .expect("updated rotated leaf world bounds");
        // After +90deg Y rotation, local X=[0,1] maps along -Z=[0,-1] (center ~ [0, 1, -0.5]), size ~ [0.1, 2.0, 1.0].
        assert!(
            leaf_bounds.center[2] < -0.4 && leaf_bounds.size[2] > 0.9 && leaf_bounds.size[0] < 0.2,
            "expected rotated AABB around [0,1,-0.5] size [0.1,2.0,1.0], got {leaf_bounds:?}"
        );
    }
}
