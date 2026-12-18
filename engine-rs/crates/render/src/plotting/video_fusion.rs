//! 3D Video Projection Fusion (`Projection` frustum + receiver quads & `Plane` mode) (`F12.8`, `P39`).

use std::collections::HashMap;

use bevy::{
    asset::RenderAssetUsages,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};
use digitaltwin_scene::{
    CameraPose, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
    TwinVideoFusionKind,
};

use crate::{
    asset_hub::BinaryAssetHub,
    registry::NodeWorldBounds,
    scene3d::{NodeSpawnContext, TwinSceneEntity},
};

use super::{
    apply_shadow_flags, finite_clamp, prop_bool, prop_f32, prop_str, prop_str_list, prop_vec2_e8,
    queue_chinese_comma_diagnostics, spawn_plotting_root, transform_bounds_to_world,
};

/// Active video-fusion projector configuration stored in [`VideoFusionRegistry`].
#[derive(Debug, Clone)]
pub struct VideoFusionProjector {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Source `VideoFusion` node ID.
    pub node_id: String,
    /// `Projection` or `Plane`.
    pub kind: TwinVideoFusionKind,
    /// Target scene node IDs eligible to receive projected video.
    pub target_node_ids: Vec<String>,
    /// Resolved target node IDs that actually have `receive_video_fusion == true`.
    pub active_receiver_ids: Vec<String>,
    /// Vertical field of view in degrees.
    pub fov: f32,
    /// Projection / plane size `[width, height]`.
    pub size: [f32; 2],
    /// Near clip distance.
    pub near: f32,
    /// Far clip distance.
    pub far: f32,
    /// Depth bias to avoid Z-fighting on receiver surfaces.
    pub depth_bias: f32,
    /// Video / canvas texture URL or `CanvasVideoTextures` key.
    pub video_url: String,
    /// Alpha opacity `[0.0, 1.0]`.
    pub alpha: f32,
    /// Optional alpha mask URL.
    pub alpha_map_url: Option<String>,
    /// Optional explicit projector camera pose.
    pub camera_pose: Option<CameraPose>,
    /// Projector node's resolved world position (used as fallback origin when `camera_pose` is `None`).
    pub world_position: [f32; 3],
    /// Material handle updated by `sync_video_fusion_textures`.
    pub material: Handle<StandardMaterial>,
}

/// Resource tracking active video-fusion projectors per `(slot, node_id)`.
#[derive(Resource, Default, Debug)]
pub struct VideoFusionRegistry {
    /// Active projectors keyed by `(slot, node_id)`.
    pub projectors: HashMap<(usize, String), VideoFusionProjector>,
}

impl VideoFusionRegistry {
    /// Clears all projectors belonging to `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        self.projectors.retain(|(s, _), _| *s != slot);
    }
}

/// Component attached on spawn so `Update` registers the projector in [`VideoFusionRegistry`].
#[derive(Component, Debug, Clone)]
pub struct PendingVideoFusionReg {
    /// Projector descriptor to insert into [`VideoFusionRegistry`].
    pub projector: VideoFusionProjector,
}

fn node_explicit_receive_video_fusion(node: &TwinSceneNode) -> Option<bool> {
    for key in [
        "receiveVideoFusion",
        "receive-video-fusion",
        "receive_video_fusion",
    ] {
        if let Some(val) = node.extra_props.get(key) {
            match val {
                TwinPropValue::Bool(b) => return Some(*b),
                TwinPropValue::Str(s) => {
                    let norm = s.trim().to_ascii_lowercase();
                    if matches!(norm.as_str(), "true" | "1") {
                        return Some(true);
                    }
                    if matches!(norm.as_str(), "false" | "0") {
                        return Some(false);
                    }
                }
                TwinPropValue::Int(i) => return Some(*i != 0),
                _ => {}
            }
        }
    }
    None
}

fn node_allows_video_fusion(twin_doc: &TwinSceneDocument, target: &TwinSceneNode) -> bool {
    if let Some(explicit) = node_explicit_receive_video_fusion(target) {
        return explicit;
    }
    target
        .material_id
        .as_deref()
        .and_then(|mid| twin_doc.materials.iter().find(|m| m.id == mid))
        .and_then(|m| m.pbr.as_ref())
        .is_none_or(|pbr| pbr.receive_video_fusion)
}

fn is_auto_discoverable_receiver(twin_doc: &TwinSceneDocument, node: &TwinSceneNode) -> bool {
    use digitaltwin_scene::{TwinMaterialKind, TwinNodeKind};

    if !node.visible
        || node.id.is_empty()
        || !matches!(
            node.kind,
            TwinNodeKind::Primitive
                | TwinNodeKind::GltfModel
                | TwinNodeKind::InstancedMesh
                | TwinNodeKind::Terrain
                | TwinNodeKind::Tiles3d
        )
    {
        return false;
    }
    let mat_kind_ok = node
        .material_id
        .as_deref()
        .and_then(|mid| twin_doc.materials.iter().find(|m| m.id == mid))
        .is_none_or(|m| m.kind == TwinMaterialKind::Pbr);
    mat_kind_ok && node_allows_video_fusion(twin_doc, node)
}

/// Evaluates whether target nodes inside `twin_doc` permit video-fusion projection
/// (`receive_video_fusion == true` on `extra_props` or linked material).
///
/// When `target_node_ids` is empty, eligible receiver nodes (`Primitive`, `GltfModel`,
/// `InstancedMesh`, `Terrain`, `Tiles3d`) with `receive_video_fusion == true` are
/// auto-discovered in document order.
#[must_use]
pub fn filter_video_fusion_receivers(
    twin_doc: &TwinSceneDocument,
    target_node_ids: &[String],
) -> Vec<String> {
    if target_node_ids.is_empty() {
        return twin_doc
            .nodes
            .iter()
            .filter(|node| is_auto_discoverable_receiver(twin_doc, node))
            .map(|node| node.id.clone())
            .collect();
    }

    let mut out = Vec::new();
    for tid in target_node_ids {
        let Some(target) = twin_doc.nodes.iter().find(|n| &n.id == tid) else {
            continue;
        };
        if node_allows_video_fusion(twin_doc, target) {
            out.push(tid.clone());
        }
    }
    out
}

/// Builds a `PrimitiveTopology::LineList` frustum wireframe mesh in local projector space (`-Z` forward).
#[must_use]
pub fn build_frustum_wireframe_mesh(fov_deg: f32, aspect: f32, near: f32, far: f32) -> Mesh {
    let fov = finite_clamp(fov_deg, 45.0, 5.0, 165.0);
    let half_tan = (fov.to_radians() * 0.5).tan();
    let n = finite_clamp(near, 0.5, 0.05, 500.0);
    let f = finite_clamp(far, n + 10.0, n + 0.5, 50_000.0);
    let asp = finite_clamp(aspect, 16.0 / 9.0, 0.1, 10.0);

    let nh = n * half_tan;
    let nw = nh * asp;
    let fh = f * half_tan;
    let fw = fh * asp;

    let positions = vec![
        [-nw, -nh, -n],
        [nw, -nh, -n],
        [nw, nh, -n],
        [-nw, nh, -n],
        [-fw, -fh, -f],
        [fw, -fh, -f],
        [fw, fh, -f],
        [-fw, fh, -f],
    ];
    let normals = vec![[0.0, 1.0, 0.0]; 8];
    let colors = vec![[0.2, 0.9, 1.0, 0.85]; 8];
    let indices = vec![
        0_u32, 1, 1, 2, 2, 3, 3, 0, // near quad
        4, 5, 5, 6, 6, 7, 7, 4, // far quad
        0, 4, 1, 5, 2, 6, 3, 7, // side edges
    ];

    Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default())
        .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
        .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
        .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, colors)
        .with_inserted_indices(Indices::U32(indices))
}

fn build_video_fusion_preview_image() -> Image {
    const W: u32 = 160;
    const H: u32 = 90;
    let mut data = Vec::with_capacity((W * H * 4) as usize);
    for y in 0..H {
        let ny = (y as f32 + 0.5) / H as f32;
        let scanline = if y % 3 == 0 { 0.86_f32 } else { 1.0_f32 };
        for x in 0..W {
            let nx = (x as f32 + 0.5) / W as f32;
            let border = !(2..W - 2).contains(&x) || !(2..H - 2).contains(&y);
            let corner_bracket = (!(16..W - 16).contains(&x) && !(5..H - 5).contains(&y))
                || (!(14..H - 14).contains(&y) && !(5..W - 5).contains(&x));
            let grid_line = (x == W / 3 || x == (2 * W) / 3 || y == H / 3 || y == (2 * H) / 3)
                && (x + y) % 2 == 0;
            let dx = (nx - 0.5) * 1.78;
            let dy = ny - 0.5;
            let dist = (dx * dx + dy * dy).sqrt();
            let reticle = (dist - 0.16).abs() < 0.015
                || ((x.abs_diff(W / 2) <= 1 && y.abs_diff(H / 2) <= 8)
                    || (y.abs_diff(H / 2) <= 1 && x.abs_diff(W / 2) <= 10));

            let (r, g, b, a) = if corner_bracket {
                (250_u8, 204_u8, 21_u8, 245_u8)
            } else if border || reticle {
                (56_u8, 189_u8, 248_u8, 225_u8)
            } else if grid_line {
                (56_u8, 189_u8, 248_u8, 120_u8)
            } else {
                let grad = (1.0 - dist * 0.65).clamp(0.25, 1.0) * scanline;
                (
                    (18.0 * grad) as u8,
                    (74.0 * grad + 28.0 * (1.0 - ny)) as u8,
                    (138.0 * grad + 35.0 * nx) as u8,
                    158_u8,
                )
            };
            data.extend_from_slice(&[r, g, b, a]);
        }
    }
    Image::new(
        Extent3d {
            width: W,
            height: H,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
    )
}
fn build_video_quad_mesh(width: f32, height: f32) -> Mesh {
    let hw = finite_clamp(width * 0.5, 1.0, 0.05, 5_000.0);
    let hh = finite_clamp(height * 0.5, 1.0, 0.05, 5_000.0);
    let positions = vec![
        [-hw, -hh, 0.0],
        [hw, -hh, 0.0],
        [hw, hh, 0.0],
        [-hw, hh, 0.0],
    ];
    let normals = vec![[0.0, 0.0, 1.0]; 4];
    let uvs = vec![[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]];
    let indices = vec![0_u32, 1, 2, 0, 2, 3];
    Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_indices(Indices::U32(indices))
}

fn projector_pose_transform(pose: Option<&CameraPose>) -> Transform {
    let Some(p) = pose else {
        return Transform::IDENTITY;
    };
    let pos = Vec3::from_array(p.position);
    let tgt = Vec3::from_array(p.target);
    if !pos.is_finite() {
        return Transform::IDENTITY;
    }
    if !tgt.is_finite() {
        return Transform::from_translation(pos);
    }
    let diff = tgt - pos;
    if !diff.is_finite() || diff.length_squared() < 1e-6 {
        return Transform::from_translation(pos);
    }
    let up = if diff.normalize().dot(Vec3::Y).abs() > 0.98 {
        Vec3::Z
    } else {
        Vec3::Y
    };
    Transform::from_translation(pos).looking_at(tgt, up)
}

fn world_to_local_transform(root_world: &Transform, child_world: &Transform) -> Transform {
    let root_mat = root_world.to_matrix();
    if root_mat.determinant().abs() <= 1e-8 {
        return Transform::IDENTITY;
    }
    Transform::from_matrix(root_mat.inverse() * child_world.to_matrix())
}

fn resolve_node_world_pos(doc: &TwinSceneDocument, node_id: &str) -> Option<Vec3> {
    let mut chain = Vec::new();
    let mut cur_id = Some(node_id);
    while let Some(id) = cur_id {
        if chain.len() >= 64 {
            break;
        }
        let node = doc.nodes.iter().find(|n| n.id == id)?;
        chain.push(node);
        cur_id = node.parent_id.as_deref();
    }
    let mut world = Transform::IDENTITY;
    for node in chain.into_iter().rev() {
        let local = Transform::from_translation(Vec3::from_array(node.position))
            .with_rotation(Quat::from_euler(
                EulerRot::YXZ,
                node.rotation_deg[1].to_radians(),
                node.rotation_deg[0].to_radians(),
                node.rotation_deg[2].to_radians(),
            ))
            .with_scale(Vec3::from_array(node.scale));
        world = world * local;
    }
    world.translation.is_finite().then_some(world.translation)
}

fn prop_target_vec3(node: &TwinSceneNode) -> Option<[f32; 3]> {
    for key in ["target", "camera-target", "cameraTarget"] {
        match node.extra_props.get(key) {
            Some(TwinPropValue::Vec3(v)) if v.iter().all(|c| c.is_finite()) => return Some(*v),
            Some(TwinPropValue::FloatList(v))
                if v.len() >= 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
            {
                return Some([v[0] as f32, v[1] as f32, v[2] as f32]);
            }
            _ => {}
        }
    }
    None
}

fn prop_named_vec3(node: &TwinSceneNode, key: &str) -> Option<Vec3> {
    match node.extra_props.get(key) {
        Some(TwinPropValue::Vec3(v)) if v.iter().all(|c| c.is_finite()) => {
            Some(Vec3::from_array(*v))
        }
        Some(TwinPropValue::FloatList(v))
            if v.len() >= 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
        {
            Some(Vec3::new(v[0] as f32, v[1] as f32, v[2] as f32))
        }
        _ => None,
    }
}

fn resolve_spherical_or_vector_pose(
    node: &TwinSceneNode,
    world_position: [f32; 3],
) -> Option<CameraPose> {
    let origin = Vec3::from_array(world_position);
    if !origin.is_finite() {
        return None;
    }
    if let Some(target) = prop_target_vec3(node) {
        return Some(CameraPose {
            position: world_position,
            target,
        });
    }
    let radius = finite_clamp(
        prop_f32(node, &["camera-radius", "cameraRadius"], 30.0),
        30.0,
        0.5,
        50_000.0,
    );
    if node.extra_props.contains_key("camera-alpha")
        || node.extra_props.contains_key("cameraAlpha")
        || node.extra_props.contains_key("camera-beta")
        || node.extra_props.contains_key("cameraBeta")
    {
        let alpha_rad = prop_f32(node, &["camera-alpha", "cameraAlpha"], 0.0).to_radians();
        let beta_rad = finite_clamp(
            prop_f32(node, &["camera-beta", "cameraBeta"], 60.0),
            60.0,
            1.0,
            179.0,
        )
        .to_radians();
        let dir = Vec3::new(
            beta_rad.sin() * alpha_rad.sin(),
            -beta_rad.cos(),
            -beta_rad.sin() * alpha_rad.cos(),
        )
        .normalize_or(Vec3::NEG_Z);
        return Some(CameraPose {
            position: world_position,
            target: (origin + dir * radius).to_array(),
        });
    }
    if let Some(pvec) = prop_named_vec3(node, "perspective-vector")
        && let Some(dir) = pvec.try_normalize()
    {
        return Some(CameraPose {
            position: world_position,
            target: (origin + dir * radius).to_array(),
        });
    }
    None
}

/// Spawns a `TwinNodeKind::VideoFusion` projector/plane node.
pub fn spawn_video_fusion_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) {
    let root = spawn_plotting_root(ctx);
    let mut chinese_comma_fields = Vec::new();
    let (
        kind,
        target_node_ids,
        fov,
        size,
        near,
        far,
        depth_bias,
        video_url,
        alpha,
        alpha_map_url,
        camera_pose,
        payload_hls_url,
        payload_rtsp_url,
        payload_plane_distance,
        _payload_back_face_culling,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::VideoFusion {
            kind,
            target_node_ids,
            fov,
            size,
            near,
            far,
            depth_bias,
            video_url,
            alpha,
            alpha_map_url,
            camera_pose,
            protocol_type: _,
            hls_url,
            rtsp_url,
            rtsp_transport: _,
            allow_h265: _,
            plane_distance,
            back_face_culling,
        }) => (
            *kind,
            target_node_ids.clone(),
            *fov,
            *size,
            *near,
            *far,
            *depth_bias,
            video_url.clone(),
            *alpha,
            alpha_map_url.clone(),
            *camera_pose,
            hls_url.clone(),
            rtsp_url.clone(),
            *plane_distance,
            *back_face_culling,
        ),
        _ => {
            let kind = if prop_str(ctx.node, &["kind", "mode"])
                .is_some_and(|s| s.eq_ignore_ascii_case("plane"))
            {
                TwinVideoFusionKind::Plane
            } else {
                TwinVideoFusionKind::Projection
            };
            let (sz, cc_sz) = prop_vec2_e8(ctx.node, &["size"], [8.0, 4.5]);
            if cc_sz {
                chinese_comma_fields.push("size".to_owned());
            }
            let fallback_pose = prop_target_vec3(ctx.node).map(|target| CameraPose {
                position: ctx.world_transform.translation.to_array(),
                target,
            });
            (
                kind,
                prop_str_list(
                    ctx.node,
                    &["targetNodeIds", "target-node-ids", "targetId", "target-id"],
                ),
                prop_f32(ctx.node, &["fov"], 45.0),
                sz,
                prop_f32(ctx.node, &["near"], 0.5),
                prop_f32(ctx.node, &["far"], 40.0),
                prop_f32(ctx.node, &["depthBias", "depth-bias"], 0.002),
                prop_str(ctx.node, &["videoUrl", "video-url", "url"])
                    .unwrap_or_default()
                    .to_owned(),
                prop_f32(ctx.node, &["alpha"], 0.9),
                prop_str(ctx.node, &["alphaMapUrl", "alpha-map-url"]).map(str::to_owned),
                fallback_pose,
                prop_str(ctx.node, &["hlsUrl", "video-hls-address"]).map(str::to_owned),
                prop_str(ctx.node, &["rtspUrl", "video-rtsp-address"]).map(str::to_owned),
                prop_f32(ctx.node, &["planeDistance", "plane-distance"], 10.0),
                prop_bool(ctx.node, &["backFaceCulling"], true),
            )
        }
    };

    queue_chinese_comma_diagnostics(
        ctx.commands,
        root,
        ctx.slot,
        &ctx.node.id,
        chinese_comma_fields,
    );

    let effective_video_url = if !video_url.trim().is_empty() {
        video_url
    } else if let Some(h) = payload_hls_url.filter(|s| !s.trim().is_empty()) {
        h
    } else {
        payload_rtsp_url.unwrap_or_default()
    };
    let safe_fov = finite_clamp(fov, 45.0, 5.0, 165.0);
    let safe_near = finite_clamp(near, 0.5, 0.05, 500.0);
    let safe_far = finite_clamp(far, safe_near + 10.0, safe_near + 0.5, 50_000.0);
    let safe_depth_bias = finite_clamp(depth_bias, 0.002, -1.0, 1.0);
    let eff_alpha = finite_clamp(alpha * ctx.node.opacity, 0.9, 0.05, 1.0);
    let tex = if effective_video_url.is_empty() {
        None
    } else {
        ctx.binary_hub
            .and_then(|h| h.resolve_image(&effective_video_url, false))
    };

    let video_mat = ctx.materials.add(StandardMaterial {
        base_color: Color::srgba(1.0, 1.0, 1.0, eff_alpha),
        base_color_texture: tex.clone(),
        emissive: if tex.is_none() {
            LinearRgba::rgb(0.08, 0.35, 0.55)
        } else {
            LinearRgba::BLACK
        },
        unlit: true,
        double_sided: true,
        cull_mode: None,
        alpha_mode: AlphaMode::Blend,
        depth_bias: safe_depth_bias,
        ..default()
    });

    let fusion_enabled = prop_bool(
        ctx.node,
        &["fusionEnabled", "enable-fusion", "enableFusion"],
        true,
    );
    let show_frustum = prop_bool(ctx.node, &["showFrustum", "show-frustum"], true);
    let world_position = ctx.world_transform.translation.to_array();
    let effective_camera_pose =
        camera_pose.or_else(|| resolve_spherical_or_vector_pose(ctx.node, world_position));

    let active_receivers = if fusion_enabled
        && (kind == TwinVideoFusionKind::Projection || !target_node_ids.is_empty())
    {
        filter_video_fusion_receivers(ctx.twin_doc, &target_node_ids)
    } else {
        Vec::new()
    };
    let w = finite_clamp(size[0].abs() * ctx.plot_scale, 8.0, 0.2, 5_000.0);
    let h = finite_clamp(size[1].abs() * ctx.plot_scale, 4.5, 0.2, 5_000.0);
    let aspect = finite_clamp(w / h, 16.0 / 9.0, 0.1, 10.0);
    let video_url = effective_video_url;

    match kind {
        TwinVideoFusionKind::Plane => {
            if fusion_enabled {
                let safe_plane_dist = finite_clamp(payload_plane_distance, 10.0, 0.0, 10_000.0);
                let plane_offset = if let Some(pose) = effective_camera_pose.as_ref() {
                    let fwd = (Vec3::from_array(pose.target) - Vec3::from_array(pose.position))
                        .normalize_or(Vec3::NEG_Z);
                    fwd * safe_plane_dist
                } else {
                    Vec3::ZERO
                };
                let quad = build_video_quad_mesh(w, h);
                let mut ecmd = ctx.commands.spawn((
                    Mesh3d(ctx.meshes.add(quad)),
                    MeshMaterial3d(video_mat.clone()),
                    Transform::from_translation(plane_offset),
                    Visibility::Inherited,
                    ctx.render_layer.clone(),
                    ChildOf(root),
                    TwinSceneEntity {
                        slot: ctx.slot,
                        layer_id: ctx.node.id.clone(),
                        is_root: false,
                    },
                ));
                apply_shadow_flags(&mut ecmd, ctx.node, true);
                let child = ecmd.id();
                ctx.visual_registry
                    .register_child(ctx.slot, &ctx.node.id, child);
            }
        }
        TwinVideoFusionKind::Projection => {
            // `root` already carries `ctx.world_transform` (`node.position` & `node.rotation_deg`),
            // so when `effective_camera_pose` is `None`, `Transform::IDENTITY` lets 3D gizmos move & rotate
            // the projector frustum and projected video frame in 60fps real time!
            let proj_tf = if let Some(pose) = effective_camera_pose.as_ref() {
                let world_proj_tf = projector_pose_transform(Some(pose));
                world_to_local_transform(&ctx.world_transform, &world_proj_tf)
            } else if let Some(recv_pos) = active_receivers
                .first()
                .or_else(|| target_node_ids.first())
                .and_then(|tid| resolve_node_world_pos(ctx.twin_doc, tid))
                && ctx.world_transform.translation.distance_squared(recv_pos) > 1e-6
            {
                let world_proj_tf = projector_pose_transform(Some(&CameraPose {
                    position: world_position,
                    target: recv_pos.into(),
                }));
                world_to_local_transform(&ctx.world_transform, &world_proj_tf)
            } else {
                Transform::IDENTITY
            };

            let quad_dist = (safe_far * 0.25).clamp(safe_near.max(1.0), 15.0);
            let visual_far = if active_receivers.is_empty() {
                quad_dist
            } else {
                safe_far.clamp(safe_near + 2.0, 22.0)
            };
            if show_frustum {
                let frustum_mesh =
                    build_frustum_wireframe_mesh(safe_fov, aspect, safe_near, visual_far);
                let frustum_mat = ctx.materials.add(StandardMaterial {
                    base_color: Color::srgba(0.25, 0.9, 1.0, 0.85),
                    emissive: LinearRgba::rgb(0.25, 1.1, 1.5),
                    unlit: true,
                    alpha_mode: AlphaMode::Blend,
                    ..default()
                });
                let frustum_child = ctx
                    .commands
                    .spawn((
                        Mesh3d(ctx.meshes.add(frustum_mesh)),
                        MeshMaterial3d(frustum_mat.clone()),
                        proj_tf,
                        Visibility::Inherited,
                        ctx.render_layer.clone(),
                        ChildOf(root),
                        TwinSceneEntity {
                            slot: ctx.slot,
                            layer_id: ctx.node.id.clone(),
                            is_root: false,
                        },
                    ))
                    .id();
                ctx.visual_registry
                    .register_child(ctx.slot, &ctx.node.id, frustum_child);
                ctx.visual_registry
                    .register_material(ctx.slot, &ctx.node.id, frustum_mat);

                // Sleek 3D projector camera housing at projector origin for clear visual picking & aiming
                let cam_body_mat = ctx.materials.add(StandardMaterial {
                    base_color: if ctx.selected {
                        Color::srgb(0.18, 0.65, 0.95)
                    } else {
                        Color::srgb(0.15, 0.22, 0.32)
                    },
                    emissive: if ctx.selected {
                        LinearRgba::rgb(0.15, 0.55, 0.9)
                    } else {
                        LinearRgba::rgb(0.03, 0.12, 0.22)
                    },
                    metallic: 0.55,
                    perceptual_roughness: 0.35,
                    ..default()
                });
                ctx.commands.spawn((
                    Mesh3d(ctx.meshes.add(Cuboid::new(0.56, 0.38, 0.78))),
                    MeshMaterial3d(cam_body_mat),
                    proj_tf * Transform::from_xyz(0.0, 0.0, 0.32),
                    Visibility::Inherited,
                    ctx.render_layer.clone(),
                    ChildOf(root),
                    TwinSceneEntity {
                        slot: ctx.slot,
                        layer_id: ctx.node.id.clone(),
                        is_root: false,
                    },
                ));
            }

            // Show projected screen frame at the frustum far plane when fusion is enabled and no explicit target mesh is hit
            if fusion_enabled && active_receivers.is_empty() {
                let half_tan = (safe_fov.to_radians() * 0.5).tan();
                let proj_h = (quad_dist * half_tan * 2.0).max(1.2);
                let proj_w = (proj_h * aspect).max(1.6);
                let quad = build_video_quad_mesh(proj_w, proj_h);
                let quad_tf =
                    proj_tf * Transform::from_translation(Vec3::new(0.0, 0.0, -quad_dist));
                let mut quad_cmd = ctx.commands.spawn((
                    Mesh3d(ctx.meshes.add(quad)),
                    MeshMaterial3d(video_mat.clone()),
                    quad_tf,
                    Visibility::Inherited,
                    ctx.render_layer.clone(),
                    ChildOf(root),
                    TwinSceneEntity {
                        slot: ctx.slot,
                        layer_id: ctx.node.id.clone(),
                        is_root: false,
                    },
                ));
                apply_shadow_flags(&mut quad_cmd, ctx.node, true);
                let quad_child = quad_cmd.id();
                ctx.visual_registry
                    .register_child(ctx.slot, &ctx.node.id, quad_child);
            }
        }
    }

    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, video_mat.clone());

    let local_bounds = NodeWorldBounds {
        center: [0.0, 0.0, 0.0],
        size: [w.max(2.0), h.max(2.0), safe_far.max(2.0)],
    };
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        transform_bounds_to_world(local_bounds, &ctx.world_transform),
    );

    let resolved_camera_pose = effective_camera_pose.or_else(|| {
        let has_rot = ctx
            .node
            .rotation_deg
            .iter()
            .any(|deg| deg.is_finite() && deg.abs() > 1e-3);
        if has_rot {
            let fwd = ctx.world_transform.forward().as_vec3();
            let origin = Vec3::from_array(world_position);
            Some(CameraPose {
                position: world_position,
                target: (origin + fwd * 10.0).to_array(),
            })
        } else {
            None
        }
    });

    ctx.commands.entity(root).insert(PendingVideoFusionReg {
        projector: VideoFusionProjector {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            kind,
            target_node_ids,
            active_receiver_ids: active_receivers,
            fov: safe_fov,
            size: [w, h],
            near: safe_near,
            far: safe_far,
            depth_bias: safe_depth_bias,
            video_url,
            alpha: eff_alpha,
            alpha_map_url,
            camera_pose: resolved_camera_pose,
            world_position,
            material: video_mat,
        },
    });
}

/// Registers newly spawned projectors into [`VideoFusionRegistry`] and refreshes textures
/// from [`BinaryAssetHub`] when video/image frames arrive.
pub fn sync_video_fusion_textures(
    mut commands: Commands,
    mut registry: ResMut<VideoFusionRegistry>,
    binary_hub: Option<Res<BinaryAssetHub>>,
    mut materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut images: Option<ResMut<Assets<Image>>>,
    mut preview_tex: Local<Option<Handle<Image>>>,
    pending: Query<(Entity, &PendingVideoFusionReg)>,
) {
    for (entity, item) in &pending {
        let key = (item.projector.slot, item.projector.node_id.clone());
        registry.projectors.insert(key, item.projector.clone());
        commands.entity(entity).remove::<PendingVideoFusionReg>();
    }

    let Some(mats) = materials.as_deref_mut() else {
        return;
    };
    for proj in registry.projectors.values() {
        if let Some(hub) = binary_hub.as_deref()
            && !proj.video_url.is_empty()
            && let Some(tex) = hub.resolve_image(&proj.video_url, false)
        {
            if let Some(mut mat) = mats.get_mut(&proj.material)
                && mat.base_color_texture.as_ref().map(Handle::id) != Some(tex.id())
            {
                mat.base_color_texture = Some(tex);
                mat.base_color = Color::srgba(1.0, 1.0, 1.0, proj.alpha);
                mat.emissive = LinearRgba::BLACK;
            }
            continue;
        }
        if let Some(imgs) = images.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&proj.material)
            && mat.base_color_texture.is_none()
        {
            let fallback = preview_tex
                .get_or_insert_with(|| imgs.add(build_video_fusion_preview_image()))
                .clone();
            mat.base_color_texture = Some(fallback);
            mat.emissive = LinearRgba::rgb(0.08, 0.35, 0.55);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{env::SlotSurfaceModifiers, registry::NodeVisualRegistry};
    use bevy::camera::visibility::RenderLayers;
    use digitaltwin_scene::{TwinNodeKind, TwinSceneNode};

    #[test]
    fn projection_avoids_double_translation_and_suppresses_far_quad_with_active_receivers() {
        let mut world = World::new();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<StandardMaterial>>();
        world.init_resource::<NodeVisualRegistry>();

        let receiver = TwinSceneNode {
            id: "wall-receiver".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 1.5, 0.0],
            ..TwinSceneNode::default()
        };
        let proj_node = TwinSceneNode {
            id: "video-proj-1".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            position: [0.0, 2.0, 6.0],
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: vec!["wall-receiver".to_owned()],
                fov: 45.0,
                size: [8.0, 4.5],
                near: 0.5,
                far: 40.0,
                depth_bias: 0.002,
                video_url: "feed.mp4".to_owned(),
                alpha: 0.9,
                alpha_map_url: None,
                camera_pose: Some(CameraPose {
                    position: [0.0, 2.0, 6.0],
                    target: [0.0, 1.5, 0.0],
                }),
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            ..TwinSceneNode::default()
        };
        let proj_no_recv = TwinSceneNode {
            id: "video-proj-fallback".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            position: [0.0, 2.0, 6.0],
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: Vec::new(),
                fov: 45.0,
                size: [8.0, 4.5],
                near: 0.5,
                far: 40.0,
                depth_bias: 0.002,
                video_url: "feed.mp4".to_owned(),
                alpha: 0.9,
                alpha_map_url: None,
                camera_pose: None,
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            ..TwinSceneNode::default()
        };
        let twin_doc_with_recv = TwinSceneDocument {
            nodes: vec![receiver, proj_node.clone()],
            ..TwinSceneDocument::default()
        };
        let twin_doc_no_recv = TwinSceneDocument {
            nodes: vec![proj_no_recv.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut visual_registry = NodeVisualRegistry::default();
        let mut queue = bevy::ecs::world::CommandQueue::default();

        {
            let mut commands = Commands::new(&mut queue, &world);
            for (node, doc) in [
                (&proj_node, &twin_doc_with_recv),
                (&proj_no_recv, &twin_doc_no_recv),
            ] {
                let root_tf = Transform::from_translation(Vec3::from_array(node.position));
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
                    node,
                    twin_doc: doc,
                    material_map: &mat_map,
                    parent_entity: None,
                    local_transform: root_tf,
                    world_transform: root_tf,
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
                spawn_video_fusion_node(&mut ctx);
            }
        }
        queue.apply(&mut world);

        let rec_active = visual_registry.get(0, "video-proj-1").expect("active proj");
        assert_eq!(
            rec_active.child_entities.len(),
            1,
            "active receiver must suppress distant -safe_far fallback quad"
        );
        let root_e = rec_active.root_entity.expect("root entity");
        let frustum_e = rec_active.child_entities[0];
        let root_tf = *world.entity(root_e).get::<Transform>().expect("root tf");
        let frustum_tf = *world
            .entity(frustum_e)
            .get::<Transform>()
            .expect("frustum tf");
        assert!(
            frustum_tf.translation.length() < 1e-4,
            "frustum child must not double-translate when root carries node.position, got {:?}",
            frustum_tf.translation
        );
        let combined_pos = (root_tf * frustum_tf).translation;
        assert!(
            (combined_pos - Vec3::new(0.0, 2.0, 6.0)).length() < 1e-4,
            "combined world position should equal [0, 2, 6], got {combined_pos:?}"
        );

        let pending = world
            .entity(root_e)
            .get::<PendingVideoFusionReg>()
            .expect("pending reg");
        assert_eq!(pending.projector.world_position, [0.0, 2.0, 6.0]);

        let rec_fallback = visual_registry
            .get(0, "video-proj-fallback")
            .expect("fallback proj");
        assert_eq!(
            rec_fallback.child_entities.len(),
            2,
            "empty active_receivers should still spawn frustum + fallback quad"
        );
        let quad_e = rec_fallback.child_entities[1];
        let quad_tf = *world.entity(quad_e).get::<Transform>().expect("quad tf");
        assert!(
            (quad_tf.translation.z - (-10.0)).abs() < 1e-4,
            "fallback quad z-offset should be clamped to (40*0.25).clamp(1.0, 15.0) = -10.0, got {:?}",
            quad_tf.translation
        );
    }

    #[test]
    fn filter_and_spawn_auto_discover_receivers_when_target_node_ids_is_empty() {
        let mut world = World::new();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<StandardMaterial>>();
        world.init_resource::<NodeVisualRegistry>();

        let mut ground = TwinSceneNode {
            id: "ground-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [2.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        ground
            .extra_props
            .insert("receiveVideoFusion".to_owned(), TwinPropValue::Bool(true));

        let mut blocked = TwinSceneNode {
            id: "blocked-prim".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [-3.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        blocked.extra_props.insert(
            "receive-video-fusion".to_owned(),
            TwinPropValue::Bool(false),
        );

        let marker = TwinSceneNode {
            id: "marker-1".to_owned(),
            kind: TwinNodeKind::Marker,
            ..TwinSceneNode::default()
        };

        let proj_node = TwinSceneNode {
            id: "video-proj-auto".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            position: [2.0, 1.0, 0.0],
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: Vec::new(),
                fov: 45.0,
                size: [8.0, 4.5],
                near: 0.5,
                far: 200.0,
                depth_bias: 0.01,
                video_url: "feed.mp4".to_owned(),
                alpha: 0.9,
                alpha_map_url: None,
                camera_pose: None,
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            ..TwinSceneNode::default()
        };

        let twin_doc = TwinSceneDocument {
            nodes: vec![ground, blocked, marker, proj_node.clone()],
            ..TwinSceneDocument::default()
        };

        // Empty target_node_ids auto-discovers only eligible receiveVideoFusion=true geometry nodes.
        assert_eq!(
            filter_video_fusion_receivers(&twin_doc, &[]),
            vec!["ground-1".to_owned()]
        );
        // Non-empty target_node_ids preserves explicit filtering.
        assert_eq!(
            filter_video_fusion_receivers(
                &twin_doc,
                &["ground-1".to_owned(), "blocked-prim".to_owned()]
            ),
            vec!["ground-1".to_owned()]
        );

        let mat_map = HashMap::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut visual_registry = NodeVisualRegistry::default();
        let mut queue = bevy::ecs::world::CommandQueue::default();

        {
            let mut commands = Commands::new(&mut queue, &world);
            let root_tf = Transform::from_translation(Vec3::from_array(proj_node.position));
            let mut ctx = NodeSpawnContext {
                slot: 0,
                render_layer: RenderLayers::layer(0),
                node: &proj_node,
                twin_doc: &twin_doc,
                material_map: &mat_map,
                parent_entity: None,
                local_transform: root_tf,
                world_transform: root_tf,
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
            spawn_video_fusion_node(&mut ctx);
        }
        queue.apply(&mut world);

        let rec = visual_registry
            .get(0, "video-proj-auto")
            .expect("auto-discovered proj");
        assert_eq!(
            rec.child_entities.len(),
            1,
            "auto-discovered receiver suppresses far fallback quad"
        );
        let root_e = rec.root_entity.expect("root entity");
        let pending = world
            .entity(root_e)
            .get::<PendingVideoFusionReg>()
            .expect("pending reg");
        assert_eq!(pending.projector.active_receiver_ids, vec!["ground-1"]);
    }

    #[test]
    fn spherical_camera_angles_show_frustum_false_and_fusion_disabled_behave_per_manual() {
        let mut world = World::new();
        let mat_map = HashMap::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut visual_registry = NodeVisualRegistry::default();

        let mut spherical_node = TwinSceneNode {
            id: "vf-spherical".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            position: [0.0, 10.0, 0.0],
            ..TwinSceneNode::default()
        };
        spherical_node
            .extra_props
            .insert("camera-alpha".to_owned(), TwinPropValue::Float(0.0));
        spherical_node
            .extra_props
            .insert("camera-beta".to_owned(), TwinPropValue::Float(90.0));
        spherical_node
            .extra_props
            .insert("camera-radius".to_owned(), TwinPropValue::Float(20.0));
        spherical_node
            .extra_props
            .insert("showFrustum".to_owned(), TwinPropValue::Bool(false));

        let mut disabled_node = TwinSceneNode {
            id: "vf-disabled".to_owned(),
            kind: TwinNodeKind::VideoFusion,
            position: [5.0, 5.0, 5.0],
            ..TwinSceneNode::default()
        };
        disabled_node
            .extra_props
            .insert("fusionEnabled".to_owned(), TwinPropValue::Bool(false));
        disabled_node
            .extra_props
            .insert("showFrustum".to_owned(), TwinPropValue::Bool(false));

        let twin_doc = TwinSceneDocument {
            nodes: vec![spherical_node.clone(), disabled_node.clone()],
            ..TwinSceneDocument::default()
        };

        let mut queue = bevy::ecs::world::CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            for node in [&spherical_node, &disabled_node] {
                let root_tf = Transform::from_translation(Vec3::from_array(node.position));
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
                    node,
                    twin_doc: &twin_doc,
                    material_map: &mat_map,
                    parent_entity: None,
                    local_transform: root_tf,
                    world_transform: root_tf,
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
                spawn_video_fusion_node(&mut ctx);
            }
        }
        queue.apply(&mut world);

        let rec_sph = visual_registry
            .get(0, "vf-spherical")
            .expect("vf-spherical");
        assert_eq!(
            rec_sph.child_entities.len(),
            1,
            "showFrustum=false hides frustum wireframe, leaving only the projected video quad"
        );
        let root_sph = rec_sph.root_entity.expect("root_sph");
        let reg_sph = world
            .entity(root_sph)
            .get::<PendingVideoFusionReg>()
            .expect("reg_sph");
        let pose = reg_sph
            .projector
            .camera_pose
            .expect("spherical camera pose");
        assert!(
            (pose.target[0] - 0.0).abs() < 1e-3
                && (pose.target[1] - 10.0).abs() < 1e-3
                && (pose.target[2] - (-20.0)).abs() < 1e-3,
            "alpha=0, beta=90, radius=20 from (0,10,0) must aim at (0,10,-20), got {:?}",
            pose.target
        );

        let rec_dis = visual_registry.get(0, "vf-disabled").expect("vf-disabled");
        assert_eq!(
            rec_dis.child_entities.len(),
            0,
            "fusionEnabled=false + showFrustum=false spawns zero projected quads or helpers"
        );
    }
}
