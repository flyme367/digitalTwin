//! Bevy 0.20.1 camera projection (`Perspective`/`Orthographic`/`SubCameraView`) sync
//! and procedural articulated 3D third-person avatar rigs (`F8.4`).

use std::collections::HashMap;
use std::f32::consts::{FRAC_PI_2, PI, TAU};

use crate::materials::ao_bake::AoRegionHelperMesh;
use bevy::{
    camera::{
        Camera, OrthographicProjection, PerspectiveProjection, Projection, ScalingMode,
        SubCameraView, visibility::RenderLayers,
    },
    ecs::query::QueryFilter,
    light::{NotShadowCaster, NotShadowReceiver},
    pbr::{MeshMaterial3d, StandardMaterial},
    prelude::{
        Assets, ChildOf, Color, Commands, Component, Cuboid, Cylinder, Entity, Image, LinearRgba,
        Mesh, Mesh3d, Quat, Query, Sphere, Transform, UVec2, Vec2, Vec3, Visibility, default,
    },
};
use digitaltwin_scene::{
    AvatarRigState, BoardLayerStack, CameraProjectionParams, ThirdPersonAvatarKind, TwinCameraKind,
    TwinPropValue, TwinSceneDocument, resolve_active_camera,
    resolve_editor_camera_world_pose_with_live, resolve_stationary_third_person_avatar,
};

use crate::avatar_meshes::{
    LoftRing, VehicleStation, build_ambulance_rear_door_image, build_ambulance_side_livery_image,
    build_balloon_envelope_image, build_balloon_envelope_mesh, build_conformal_vehicle_glass,
    build_conformal_vehicle_side_panel, build_curved_medallion_disc, build_license_plate_image,
    build_loft_mesh, build_robot_back_emblem_image, build_sedan_taillight_image,
    build_stadium_handle_ring, build_textured_panel_quad, build_vehicle_hull_mesh,
    build_wheel_arch_flare, build_wicker_basket_image, build_worker_head_image,
    subdivide_vehicle_stations,
};

/// Zero-sized marker placed on every child `Mesh3d` spawned for a third-person avatar rig
/// so static ground `AO区域` heightfield baking never stamps moving avatar silhouettes onto the floor.
#[derive(Component, Debug, Clone, Copy, Default)]
pub struct TwinAvatarMesh;

/// Root entity marker for a canvas slot's procedural third-person avatar rig.
#[derive(Component, Debug, Clone, PartialEq, Eq)]
pub struct TwinThirdPersonAvatar {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning `TwinCameraDef::id` (or `"__active__"` for single-avatar legacy calls).
    pub camera_id: String,
    /// Active avatar preset kind.
    pub kind: ThirdPersonAvatarKind,
}

/// Root entity marker for a 3D Editor white cinema film camera helper gizmo (`跟随相机` / `漫游相机` / `第一人称相机` / secondary `鸟瞰相机`).
#[derive(Component, Debug, Clone, PartialEq, Eq)]
pub struct TwinEditorCameraGizmo {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning `TwinCameraDef::id`.
    pub camera_id: String,
}

/// Child articulated part role on a [`TwinThirdPersonAvatar`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AvatarPartRole {
    Body,
    Head,
    LeftArm,
    RightArm,
    LeftForearm,
    RightForearm,
    LeftLeg,
    RightLeg,
    LeftShin,
    RightShin,
    WheelFrontLeft,
    WheelFrontRight,
    WheelRearLeft,
    WheelRearRight,
    BeaconLight,
    BurnerFlame,
}

/// Marker on child mesh entities belonging to a [`TwinThirdPersonAvatar`].
#[derive(Component, Debug, Clone, PartialEq)]
pub struct TwinAvatarPart {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning `TwinCameraDef::id` (matches parent [`TwinThirdPersonAvatar::camera_id`]).
    pub camera_id: String,
    /// Articulated part role for procedural animation.
    pub role: AvatarPartRole,
    /// Local rest offset relative to parent entity.
    pub rest_translation: Vec3,
    /// Local rest rotation relative to parent entity.
    pub rest_rotation: Quat,
}

#[inline]
fn finite_or(value: f32, fallback: f32) -> f32 {
    if value.is_finite() { value } else { fallback }
}

fn sanitize_avatar_rig(mut av: AvatarRigState) -> AvatarRigState {
    for coord in &mut av.position {
        *coord = finite_or(*coord, 0.0);
    }
    av.yaw_rad = finite_or(av.yaw_rad, 0.0);
    av.speed_mps = finite_or(av.speed_mps, 0.0);
    av.phase_rad = if av.phase_rad.is_finite() && (av.phase_rad * 4.0).is_finite() {
        av.phase_rad
    } else {
        0.0
    };
    av.bob_y = finite_or(av.bob_y, 0.0);
    av.steer_rad = finite_or(av.steer_rad, 0.0).clamp(-1.2, 1.2);
    av.pitch_rad = finite_or(av.pitch_rad, 0.0).clamp(-0.5, 0.5);
    av.roll_rad = finite_or(av.roll_rad, 0.0).clamp(-0.5, 0.5);
    av
}

/// Synchronizes Bevy's [`Camera::sub_camera_view`] and [`Projection`] from [`CameraProjectionParams`]
/// in a change-detection-friendly way (only mutating when fields meaningfully differ).
pub fn sync_camera_projection(
    camera: &mut Camera,
    projection: &mut Projection,
    params: &CameraProjectionParams,
    viewport_px: UVec2,
) {
    let vp_w = viewport_px.x.max(1);
    let vp_h = viewport_px.y.max(1);
    let aspect = (vp_w as f32 / vp_h as f32).clamp(0.05, 50.0);
    let near = if params.near.is_finite() && params.near > 0.0 && params.near <= 1_000_000.0 {
        params.near
    } else {
        0.1
    };
    let far = if params.far.is_finite() && params.far > near {
        params.far
    } else {
        10_000.0_f32.max(near + 1.0)
    };

    if params.is_ortho {
        let desired_width = finite_or(params.ortho_width, 40.0).max(0.01);
        let matches_existing = matches!(
            projection,
            Projection::Orthographic(o)
                if (o.near - near).abs() < 1e-4
                    && (o.far - far).abs() < 1e-3
                    && matches!(
                        o.scaling_mode,
                        ScalingMode::FixedHorizontal { viewport_width }
                            if (viewport_width - desired_width).abs() < 1e-4
                    )
        );
        if !matches_existing {
            *projection = Projection::Orthographic(OrthographicProjection {
                near,
                far,
                scaling_mode: ScalingMode::FixedHorizontal {
                    viewport_width: desired_width,
                },
                ..OrthographicProjection::default_3d()
            });
        }
    } else {
        let fov_rad = finite_or(params.fov_deg, 45.0)
            .clamp(1.0, 179.0)
            .to_radians();
        let matches_existing = matches!(
            projection,
            Projection::Perspective(p)
                if (p.fov - fov_rad).abs() < 1e-4
                    && (p.near - near).abs() < 1e-4
                    && (p.far - far).abs() < 1e-3
                    && (p.aspect_ratio - aspect).abs() < 1e-4
        );
        if !matches_existing {
            *projection = Projection::Perspective(PerspectiveProjection {
                fov: fov_rad,
                near,
                far,
                aspect_ratio: aspect,
                ..default()
            });
        }
    }

    let ox = finite_or(params.screen_offset[0], 0.0);
    let oy = finite_or(params.screen_offset[1], 0.0);
    let off_x = ox * vp_w as f32;
    let off_y = oy * vp_h as f32;
    if (ox.abs() > 1e-4 || oy.abs() > 1e-4)
        && viewport_px.x > 0
        && viewport_px.y > 0
        && off_x.is_finite()
        && off_y.is_finite()
    {
        let desired = SubCameraView {
            full_size: UVec2::new(vp_w, vp_h),
            offset: Vec2::new(off_x, off_y),
            size: UVec2::new(vp_w, vp_h),
        };
        let same_sub = camera.sub_camera_view.as_ref().is_some_and(|cur| {
            cur.full_size == desired.full_size
                && cur.size == desired.size
                && (cur.offset - desired.offset).length_squared() < 1e-2
        });
        if !same_sub {
            camera.sub_camera_view = Some(desired);
        }
    } else if camera.sub_camera_view.is_some() {
        camera.sub_camera_view = None;
    }
}

/// Synchronizes (spawns, updates, animates, or hides) the procedural third-person avatar rig for `slot`.
#[allow(clippy::too_many_arguments)]
pub fn sync_third_person_avatar<F1: QueryFilter, F2: QueryFilter>(
    slot: usize,
    avatar: Option<AvatarRigState>,
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    images: &mut Assets<Image>,
    roots: &mut Query<
        (
            Entity,
            &TwinThirdPersonAvatar,
            &mut Transform,
            &mut Visibility,
        ),
        F1,
    >,
    parts: &mut Query<(&TwinAvatarPart, &mut Transform), F2>,
) {
    let entries: Vec<(String, AvatarRigState)> = avatar
        .into_iter()
        .map(|av| ("__active__".to_owned(), av))
        .collect();
    sync_slot_avatar_entries(
        slot,
        &entries,
        render_layer,
        commands,
        meshes,
        materials,
        images,
        roots,
        parts,
    );
}

fn is_camera_hidden_in_doc(doc: &TwinSceneDocument, cam_id: &str, is_main: bool) -> bool {
    if is_main {
        return false;
    }
    let meta_id = format!("__cam_meta_{cam_id}");
    doc.nodes
        .iter()
        .find(|n| n.id == meta_id)
        .is_some_and(|meta| {
            matches!(
                meta.extra_props.get("cameraHidden"),
                Some(TwinPropValue::Bool(true))
            )
        })
}

/// Synchronizes all enabled `ThirdPerson` avatar rigs in `twin_doc` (active main avatar + stationary
/// scene avatars) AND 3D Editor white cinema film camera gizmos for non-main `ArcRotate`/`Follow`/`Walk`/`Fps` cameras.
#[allow(clippy::too_many_arguments)]
pub fn sync_scene_cameras_and_avatars<F1: QueryFilter, F2: QueryFilter, F3: QueryFilter>(
    slot: usize,
    active_3d: bool,
    is_editor_mode: bool,
    board: &BoardLayerStack,
    active_camera_override_id: Option<&str>,
    active_avatar: Option<AvatarRigState>,
    active_eye: Vec3,
    time_sec: f32,
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    images: &mut Assets<Image>,
    roots: &mut Query<
        (
            Entity,
            &TwinThirdPersonAvatar,
            &mut Transform,
            &mut Visibility,
        ),
        F1,
    >,
    parts: &mut Query<(&TwinAvatarPart, &mut Transform), F2>,
    cam_gizmos: &mut Query<
        (
            Entity,
            &TwinEditorCameraGizmo,
            &mut Transform,
            &mut Visibility,
        ),
        F3,
    >,
) {
    sync_scene_cameras_and_avatars_with_live(
        slot,
        active_3d,
        is_editor_mode,
        board,
        active_camera_override_id,
        active_avatar,
        active_eye,
        time_sec,
        None,
        render_layer,
        commands,
        meshes,
        materials,
        images,
        roots,
        parts,
        cam_gizmos,
    );
}

/// Synchronizes all enabled `ThirdPerson` avatar rigs and 3D Editor white cinema camera gizmos,
/// optionally using live runtime target poses so `跟随相机` helpers track animated targets.
#[allow(clippy::too_many_arguments)]
pub fn sync_scene_cameras_and_avatars_with_live<
    F1: QueryFilter,
    F2: QueryFilter,
    F3: QueryFilter,
>(
    slot: usize,
    active_3d: bool,
    is_editor_mode: bool,
    board: &BoardLayerStack,
    active_camera_override_id: Option<&str>,
    active_avatar: Option<AvatarRigState>,
    active_eye: Vec3,
    time_sec: f32,
    live_targets: Option<&HashMap<String, ([f32; 3], f32)>>,
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    images: &mut Assets<Image>,
    roots: &mut Query<
        (
            Entity,
            &TwinThirdPersonAvatar,
            &mut Transform,
            &mut Visibility,
        ),
        F1,
    >,
    parts: &mut Query<(&TwinAvatarPart, &mut Transform), F2>,
    cam_gizmos: &mut Query<
        (
            Entity,
            &TwinEditorCameraGizmo,
            &mut Transform,
            &mut Visibility,
        ),
        F3,
    >,
) {
    let twin_doc = board.twin_scene_doc.as_ref().filter(|_| active_3d);
    let active_cam = resolve_active_camera(twin_doc, active_camera_override_id);
    let active_cam_id = active_cam.map(|c| c.id.as_str()).unwrap_or("");

    let mut avatar_entries: Vec<(String, AvatarRigState)> = Vec::new();
    if let Some(doc) = twin_doc {
        for cam in &doc.cameras {
            if cam.kind != TwinCameraKind::ThirdPerson {
                continue;
            }
            let is_main = cam.id == active_cam_id;
            if !is_main && is_camera_hidden_in_doc(doc, &cam.id, false) {
                continue;
            }
            let rig = if is_main {
                active_avatar
                    .unwrap_or_else(|| resolve_stationary_third_person_avatar(cam, doc, time_sec))
            } else {
                resolve_stationary_third_person_avatar(cam, doc, time_sec)
            };
            avatar_entries.push((cam.id.clone(), rig));
        }
    } else if active_3d && let Some(av) = active_avatar {
        avatar_entries.push(("__active__".to_owned(), av));
    }

    sync_slot_avatar_entries(
        slot,
        &avatar_entries,
        render_layer,
        commands,
        meshes,
        materials,
        images,
        roots,
        parts,
    );

    sync_editor_camera_gizmos(
        slot,
        active_3d && is_editor_mode,
        board,
        active_cam_id,
        active_eye,
        live_targets,
        render_layer,
        commands,
        meshes,
        materials,
        cam_gizmos,
    );
}

#[allow(clippy::too_many_arguments)]
fn sync_slot_avatar_entries<F1: QueryFilter, F2: QueryFilter>(
    slot: usize,
    entries: &[(String, AvatarRigState)],
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    images: &mut Assets<Image>,
    roots: &mut Query<
        (
            Entity,
            &TwinThirdPersonAvatar,
            &mut Transform,
            &mut Visibility,
        ),
        F1,
    >,
    parts: &mut Query<(&TwinAvatarPart, &mut Transform), F2>,
) {
    // Despawn or hide stale avatar roots for cameras that were deleted or changed preset kind.
    let mut existing_ids: Vec<(Entity, String, ThirdPersonAvatarKind)> = Vec::new();
    for (entity, marker, _, _) in roots.iter() {
        if marker.slot == slot {
            existing_ids.push((entity, marker.camera_id.clone(), marker.kind));
        }
    }

    if entries.is_empty() {
        for (_, marker, _, mut vis) in roots.iter_mut() {
            if marker.slot == slot && *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
        }
        return;
    }

    for (entity, cam_id, kind) in &existing_ids {
        match entries.iter().find(|(id, _)| id == cam_id) {
            Some((_, av)) if av.kind != *kind => {
                commands.entity(*entity).despawn();
            }
            None => {
                commands.entity(*entity).despawn();
            }
            _ => {}
        }
    }

    for (cam_id, raw_av) in entries {
        let av = sanitize_avatar_rig(*raw_av);
        let already_alive = existing_ids
            .iter()
            .any(|(_, id, kind)| id == cam_id && *kind == av.kind);
        if !already_alive {
            spawn_avatar_rig_with_id(
                slot,
                cam_id.clone(),
                av,
                render_layer,
                commands,
                meshes,
                materials,
                images,
            );
            continue;
        }

        let pos_y = finite_or(av.position[1] + av.bob_y, av.position[1]);
        let root_rot = Quat::from_rotation_y(av.yaw_rad)
            * Quat::from_rotation_x(av.pitch_rad)
            * Quat::from_rotation_z(av.roll_rad);
        for (_, marker, mut tf, mut vis) in roots.iter_mut() {
            if marker.slot == slot && marker.camera_id == *cam_id {
                tf.translation = Vec3::new(av.position[0], pos_y, av.position[2]);
                tf.rotation = root_rot;
                if *vis != Visibility::Inherited {
                    *vis = Visibility::Inherited;
                }
            }
        }

        animate_avatar_parts_for_camera(slot, cam_id, &av, parts);
    }
}

fn animate_avatar_parts_for_camera<F2: QueryFilter>(
    slot: usize,
    cam_id: &str,
    av: &AvatarRigState,
    parts: &mut Query<(&TwinAvatarPart, &mut Transform), F2>,
) {
    let abs_speed = av.speed_mps.abs();
    let moving = abs_speed > 0.05;
    let stride_gain = (abs_speed / 2.6).clamp(0.45, 1.35);
    let swing = if moving {
        av.phase_rad.sin() * 0.52 * stride_gain
    } else {
        0.0
    };
    // Natural human gait knee flexion (>= 0 bends shin backward `-Z` during swing phase)
    let left_knee = if moving {
        ((-av.phase_rad + 0.55).sin().max(0.0)) * 0.68 * stride_gain + 0.04
    } else {
        0.02
    };
    let right_knee = if moving {
        ((av.phase_rad + 0.55).sin().max(0.0)) * 0.68 * stride_gain + 0.04
    } else {
        0.02
    };
    // Natural forward elbow bend (<= 0 bends forearm forward `+Z`)
    let left_elbow = if moving {
        -0.14 - (swing.max(0.0)) * 0.55
    } else {
        -0.06
    };
    let right_elbow = if moving {
        -0.14 - ((-swing).max(0.0)) * 0.55
    } else {
        -0.06
    };

    for (part, mut tf) in parts.iter_mut() {
        if part.slot != slot || part.camera_id != cam_id {
            continue;
        }
        tf.translation = part.rest_translation;
        tf.scale = Vec3::ONE;
        match part.role {
            AvatarPartRole::LeftLeg => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(-swing);
            }
            AvatarPartRole::RightLeg => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(swing);
            }
            AvatarPartRole::LeftShin => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(left_knee);
            }
            AvatarPartRole::RightShin => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(right_knee);
            }
            AvatarPartRole::LeftArm => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(swing * 0.72);
            }
            AvatarPartRole::RightArm => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(-swing * 0.72);
            }
            AvatarPartRole::LeftForearm => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(left_elbow);
            }
            AvatarPartRole::RightForearm => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_x(right_elbow);
            }
            AvatarPartRole::WheelFrontLeft | AvatarPartRole::WheelFrontRight => {
                tf.rotation = Quat::from_rotation_y(av.steer_rad)
                    * part.rest_rotation
                    * Quat::from_rotation_y(-av.phase_rad);
            }
            AvatarPartRole::WheelRearLeft | AvatarPartRole::WheelRearRight => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_y(-av.phase_rad);
            }
            AvatarPartRole::BeaconLight => {
                tf.rotation = part.rest_rotation * Quat::from_rotation_y(av.phase_rad * 4.5);
            }
            AvatarPartRole::BurnerFlame => {
                let boost = 1.0 + av.steer_rad.clamp(0.0, 1.0) * 0.55;
                let pulse = (1.0 + (av.phase_rad * 3.2).sin().abs() * 0.35) * boost;
                tf.rotation = part.rest_rotation;
                tf.scale = Vec3::new(
                    1.0 + (boost - 1.0) * 0.25,
                    pulse,
                    1.0 + (boost - 1.0) * 0.25,
                );
            }
            AvatarPartRole::Head => {
                let yaw_look = (av.steer_rad * 0.45).clamp(-0.22, 0.22);
                tf.rotation = part.rest_rotation * Quat::from_rotation_y(yaw_look);
            }
            AvatarPartRole::Body => {
                tf.rotation = part.rest_rotation;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn sync_editor_camera_gizmos<F3: QueryFilter>(
    slot: usize,
    enable_gizmos: bool,
    board: &BoardLayerStack,
    active_cam_id: &str,
    active_eye: Vec3,
    live_targets: Option<&HashMap<String, ([f32; 3], f32)>>,
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    cam_gizmos: &mut Query<
        (
            Entity,
            &TwinEditorCameraGizmo,
            &mut Transform,
            &mut Visibility,
        ),
        F3,
    >,
) {
    if !enable_gizmos {
        for (_, marker, _, mut vis) in cam_gizmos.iter_mut() {
            if marker.slot == slot && *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
        }
        return;
    }

    let Some(doc) = board.twin_scene_doc.as_ref() else {
        for (_, marker, _, mut vis) in cam_gizmos.iter_mut() {
            if marker.slot == slot && *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
        }
        return;
    };

    let mut desired: Vec<(String, Transform)> = Vec::new();
    for cam in &doc.cameras {
        if cam.id == active_cam_id
            || matches!(
                cam.kind,
                TwinCameraKind::ThirdPerson | TwinCameraKind::Cesium
            )
            || is_camera_hidden_in_doc(doc, &cam.id, false)
        {
            continue;
        }
        let pose = resolve_editor_camera_world_pose_with_live(cam, board, live_targets);
        let pos = Vec3::from_array(pose.position);
        let tgt = Vec3::from_array(pose.target);
        if !pos.is_finite() || !tgt.is_finite() {
            continue;
        }
        let look_dir = (tgt - pos).normalize_or(Vec3::NEG_Z);
        let up = if look_dir.dot(Vec3::Y).abs() > 0.995 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let eye_dist = if active_eye.is_finite() {
            pos.distance(active_eye)
        } else {
            24.0
        };
        // Screen-adaptive cinema camera scale matching ShanHaiBi live viewport legibility across 10m..180m.
        let gizmo_scale = (eye_dist * 0.042).clamp(0.85, 5.2);
        let tf = Transform::from_translation(pos)
            .looking_to(look_dir, up)
            .with_scale(Vec3::splat(gizmo_scale));
        desired.push((cam.id.clone(), tf));
    }

    let mut existing_ids: Vec<(Entity, String)> = Vec::new();
    for (entity, marker, _, _) in cam_gizmos.iter() {
        if marker.slot == slot {
            existing_ids.push((entity, marker.camera_id.clone()));
        }
    }
    for (entity, cid) in &existing_ids {
        if !desired.iter().any(|(id, _)| id == cid) {
            commands.entity(*entity).despawn();
        }
    }

    for (cid, target_tf) in desired {
        if existing_ids.iter().any(|(_, id)| id == &cid) {
            for (_, marker, mut tf, mut vis) in cam_gizmos.iter_mut() {
                if marker.slot == slot && marker.camera_id == cid {
                    *tf = target_tf;
                    if *vis != Visibility::Inherited {
                        *vis = Visibility::Inherited;
                    }
                }
            }
        } else {
            spawn_cinema_camera_gizmo(
                slot,
                cid,
                target_tf,
                render_layer,
                commands,
                meshes,
                materials,
            );
        }
    }
}

/// Spawns ShanHaiBi's signature 3D White Cinema Film Camera helper model (pearl-white housing +
/// dual vertical top film reels + dark optical lens barrel & flared matte-box hood aiming along `-Z`).
fn spawn_cinema_camera_gizmo(
    slot: usize,
    camera_id: String,
    root_tf: Transform,
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
) {
    let root = commands
        .spawn((
            TwinEditorCameraGizmo { slot, camera_id },
            root_tf,
            Visibility::Inherited,
            render_layer.clone(),
        ))
        .id();

    let white_body = materials.add(StandardMaterial {
        base_color: Color::srgb(0.93, 0.95, 0.98),
        emissive: LinearRgba::new(0.22, 0.24, 0.27, 1.0),
        metallic: 0.12,
        perceptual_roughness: 0.28,
        clearcoat: 0.45,
        ..default()
    });
    let reel_trim = materials.add(StandardMaterial {
        base_color: Color::srgb(0.84, 0.87, 0.92),
        emissive: LinearRgba::new(0.16, 0.18, 0.21, 1.0),
        metallic: 0.28,
        perceptual_roughness: 0.32,
        ..default()
    });
    let dark_metal = materials.add(StandardMaterial {
        base_color: Color::srgb(0.16, 0.19, 0.24),
        metallic: 0.72,
        perceptual_roughness: 0.34,
        ..default()
    });
    let lens_glass = materials.add(StandardMaterial {
        base_color: Color::srgb(0.05, 0.09, 0.16),
        emissive: LinearRgba::new(0.04, 0.12, 0.24, 1.0),
        metallic: 0.4,
        perceptual_roughness: 0.06,
        clearcoat: 1.0,
        ..default()
    });

    let mut add_part = |mesh: Mesh, mat: bevy::asset::Handle<StandardMaterial>, tf: Transform| {
        commands.spawn((
            ChildOf(root),
            Mesh3d(meshes.add(mesh)),
            MeshMaterial3d(mat),
            tf,
            render_layer.clone(),
            NotShadowCaster,
            NotShadowReceiver,
            AoRegionHelperMesh,
        ));
    };

    // Main cinema camera housing (`z = -0.10..0.48`, lens apex near `z = -0.28`)
    add_part(
        Cuboid::new(0.36, 0.42, 0.58).into(),
        white_body.clone(),
        Transform::from_xyz(0.0, 0.0, 0.19),
    );
    // Side operator viewfinder pod
    add_part(
        Cuboid::new(0.09, 0.13, 0.28).into(),
        reel_trim.clone(),
        Transform::from_xyz(-0.21, 0.05, 0.17),
    );
    // Dual vertical 35mm film reels mounted fore-and-aft on top of the camera body
    let reel_rot = Quat::from_rotation_z(FRAC_PI_2);
    for reel_z in [0.02_f32, 0.37_f32] {
        add_part(
            Cylinder::new(0.185, 0.115).into(),
            white_body.clone(),
            Transform::from_xyz(0.0, 0.355, reel_z).with_rotation(reel_rot),
        );
        add_part(
            Cylinder::new(0.065, 0.13).into(),
            dark_metal.clone(),
            Transform::from_xyz(0.0, 0.355, reel_z).with_rotation(reel_rot),
        );
    }
    // Front optical lens barrel + matte-box hood pointing forward along `-Z`
    add_part(
        Cylinder::new(0.125, 0.18).into(),
        dark_metal.clone(),
        Transform::from_xyz(0.0, 0.0, -0.16).with_rotation(Quat::from_rotation_x(FRAC_PI_2)),
    );
    add_part(
        Cuboid::new(0.30, 0.24, 0.10).into(),
        white_body,
        Transform::from_xyz(0.0, 0.0, -0.27),
    );
    add_part(
        Cuboid::new(0.25, 0.19, 0.108).into(),
        dark_metal,
        Transform::from_xyz(0.0, 0.0, -0.275),
    );
    add_part(
        Cylinder::new(0.095, 0.025).into(),
        lens_glass,
        Transform::from_xyz(0.0, 0.0, -0.26).with_rotation(Quat::from_rotation_x(FRAC_PI_2)),
    );
}

struct AvatarBuilder<'a, 'w, 's> {
    slot: usize,
    camera_id: String,
    root: Entity,
    render_layer: &'a RenderLayers,
    commands: &'a mut Commands<'w, 's>,
    meshes: &'a mut Assets<Mesh>,
    materials: &'a mut Assets<StandardMaterial>,
    images: &'a mut Assets<Image>,
}

impl AvatarBuilder<'_, '_, '_> {
    fn spawn_part(
        &mut self,
        role: AvatarPartRole,
        mesh: Mesh,
        mat: StandardMaterial,
        rest: Vec3,
        rot: Quat,
    ) -> Entity {
        self.spawn_part_under(self.root, role, mesh, mat, rest, rot)
    }

    fn spawn_part_under(
        &mut self,
        parent: Entity,
        role: AvatarPartRole,
        mesh: Mesh,
        mat: StandardMaterial,
        rest: Vec3,
        rot: Quat,
    ) -> Entity {
        self.commands
            .spawn((
                ChildOf(parent),
                TwinAvatarMesh,
                TwinAvatarPart {
                    slot: self.slot,
                    camera_id: self.camera_id.clone(),
                    role,
                    rest_translation: rest,
                    rest_rotation: rot,
                },
                Mesh3d(self.meshes.add(mesh)),
                MeshMaterial3d(self.materials.add(mat)),
                Transform::from_translation(rest).with_rotation(rot),
                self.render_layer.clone(),
            ))
            .id()
    }

    fn spawn_static(&mut self, mesh: Mesh, mat: StandardMaterial, pos: Vec3, rot: Quat) -> Entity {
        self.spawn_part(AvatarPartRole::Body, mesh, mat, pos, rot)
    }

    fn attach(
        &mut self,
        parent: Entity,
        mesh: Mesh,
        mat: StandardMaterial,
        offset: Vec3,
        rot: Quat,
    ) {
        self.commands.spawn((
            ChildOf(parent),
            TwinAvatarMesh,
            Mesh3d(self.meshes.add(mesh)),
            MeshMaterial3d(self.materials.add(mat)),
            Transform::from_translation(offset).with_rotation(rot),
            self.render_layer.clone(),
        ));
    }

    fn spawn_articulated_chain_rot(
        &mut self,
        role: AvatarPartRole,
        pivot_pos: Vec3,
        pivot_rot: Quat,
        pivot_mesh: Mesh,
        pivot_mat: StandardMaterial,
        children: Vec<(Mesh, StandardMaterial, Vec3, Quat)>,
    ) -> Entity {
        let pivot_e = self.spawn_part(role, pivot_mesh, pivot_mat, pivot_pos, pivot_rot);
        for (mesh, mat, offset, rot) in children {
            self.attach(pivot_e, mesh, mat, offset, rot);
        }
        pivot_e
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_avatar_rig_with_id(
    slot: usize,
    camera_id: String,
    av: AvatarRigState,
    render_layer: &RenderLayers,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    images: &mut Assets<Image>,
) {
    let av = sanitize_avatar_rig(av);
    let pos_y = finite_or(av.position[1] + av.bob_y, av.position[1]);
    let root_rot = Quat::from_rotation_y(av.yaw_rad)
        * Quat::from_rotation_x(av.pitch_rad)
        * Quat::from_rotation_z(av.roll_rad);
    let root = commands
        .spawn((
            TwinThirdPersonAvatar {
                slot,
                camera_id: camera_id.clone(),
                kind: av.kind,
            },
            Transform::from_translation(Vec3::new(av.position[0], pos_y, av.position[2]))
                .with_rotation(root_rot),
            Visibility::Inherited,
            render_layer.clone(),
        ))
        .id();

    let mut b = AvatarBuilder {
        slot,
        camera_id,
        root,
        render_layer,
        commands,
        meshes,
        materials,
        images,
    };

    match av.kind {
        ThirdPersonAvatarKind::Robot => spawn_robot_rig(&mut b),
        ThirdPersonAvatarKind::Ambulance => spawn_ambulance_rig(&mut b),
        ThirdPersonAvatarKind::BlackCar => spawn_black_car_rig(&mut b),
        ThirdPersonAvatarKind::HotAirBalloon => spawn_balloon_rig(&mut b),
        ThirdPersonAvatarKind::Worker => spawn_worker_rig(&mut b),
    }
}

fn spawn_robot_rig(b: &mut AvatarBuilder<'_, '_, '_>) {
    let armor = StandardMaterial {
        base_color: Color::srgb(0.94, 0.96, 0.995),
        metallic: 0.06,
        reflectance: 0.52,
        perceptual_roughness: 0.24,
        diffuse_transmission: 0.14,
        emissive: LinearRgba::new(0.036, 0.042, 0.052, 1.0),
        clearcoat: 0.48,
        clearcoat_perceptual_roughness: 0.14,
        ..default()
    };
    let joint = StandardMaterial {
        base_color: Color::srgb(0.065, 0.075, 0.095),
        metallic: 0.62,
        perceptual_roughness: 0.36,
        ..default()
    };
    let visor = StandardMaterial {
        base_color: Color::srgb(0.12, 0.16, 0.24),
        metallic: 0.65,
        perceptual_roughness: 0.14,
        clearcoat: 0.90,
        ..default()
    };
    let emblem_tex = b.images.add(build_robot_back_emblem_image());
    let back_emblem_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(emblem_tex.clone()),
        diffuse_transmission: 0.12,
        emissive: LinearRgba::new(0.024, 0.028, 0.036, 1.0),
        emissive_texture: Some(emblem_tex),
        metallic: 0.06,
        perceptual_roughness: 0.24,
        clearcoat: 0.48,
        clearcoat_perceptual_roughness: 0.14,
        ..default()
    };

    // Recessed dark mechanical abdomen/waist core (`y = 0.855..1.065, rx <= 0.098, rz <= 0.070`)
    // with sculpted hydraulic ribs — strictly inset inside torso & pelvis armor so zero z-fighting can occur.
    let waist_core = build_loft_mesh(
        &[
            LoftRing::new(0.855, 0.092, 0.066),
            LoftRing::new(0.905, 0.098, 0.072),
            LoftRing::new(0.935, 0.090, 0.066),
            LoftRing::new(0.975, 0.098, 0.072),
            LoftRing::new(1.015, 0.092, 0.068),
            LoftRing::new(1.065, 0.096, 0.070),
        ],
        20,
        true,
        true,
    );
    b.spawn_static(waist_core, joint.clone(), Vec3::ZERO, Quat::IDENTITY);

    // Contoured lumbar / lower-ribcage armor plate (`y = 0.946..1.022`) featuring the signature
    // upward-curving posterior lumbar chevron arch (`/\`) and beveled inner armor thickness lips.
    let lower_rib_belt = build_loft_mesh(
        &[
            LoftRing::new(0.950, 0.122, 0.084).with_hem_sculpt(0.008, 0.0, 0.012),
            LoftRing::new(0.946, 0.136, 0.096)
                .with_profile(0.100, 0.094, 0.003, 0.26)
                .with_hem_sculpt(0.010, 0.0, 0.014)
                .with_anatomy(0.008, 0.010, 0.0),
            LoftRing::new(0.992, 0.148, 0.105)
                .with_profile(0.112, 0.102, 0.005, 0.28)
                .with_hem_sculpt(0.004, 0.0, 0.036)
                .with_anatomy(0.010, 0.012, 0.0),
            LoftRing::new(1.018, 0.152, 0.108)
                .with_profile(0.114, 0.105, 0.006, 0.28)
                .with_hem_sculpt(0.0, 0.0, 0.046)
                .with_anatomy(0.010, 0.012, 0.0),
            LoftRing::new(1.022, 0.136, 0.094).with_hem_sculpt(0.0, 0.0, 0.044),
        ],
        26,
        true,
        true,
    );
    b.spawn_static(lower_rib_belt, armor.clone(), Vec3::ZERO, Quat::IDENTITY);

    // Heroic athletic V-taper chest & latissimus carapace (`y = 1.032..1.458`) with sculpted sternum
    // pectoral cleft in front, scapula/spinal furrow in back, and matching lower chevron seam (`/\`).
    let upper_torso = build_loft_mesh(
        &[
            LoftRing::new(1.036, 0.140, 0.098).with_hem_sculpt(0.0, 0.0, 0.046),
            LoftRing::new(1.032, 0.156, 0.112)
                .with_profile(0.120, 0.108, 0.007, 0.28)
                .with_hem_sculpt(0.0, 0.0, 0.048)
                .with_anatomy(0.012, 0.012, 0.0),
            LoftRing::new(1.135, 0.182, 0.124)
                .with_profile(0.136, 0.118, 0.010, 0.30)
                .with_hem_sculpt(0.0, 0.0, 0.018)
                .with_anatomy(0.015, 0.016, 0.0),
            LoftRing::new(1.245, 0.214, 0.138)
                .with_profile(0.154, 0.130, 0.012, 0.32)
                .with_anatomy(0.018, 0.012, 0.0),
            LoftRing::new(1.345, 0.236, 0.144)
                .with_profile(0.158, 0.134, 0.008, 0.28)
                .with_hem_sculpt(-0.018, -0.008, 0.0)
                .with_anatomy(0.014, 0.010, 0.0),
            LoftRing::new(1.422, 0.176, 0.112)
                .with_profile(0.116, 0.108, 0.0, 0.22)
                .with_hem_sculpt(-0.010, -0.012, 0.0),
            LoftRing::new(1.460, 0.084, 0.076).with_hem_sculpt(0.0, -0.010, 0.0),
            LoftRing::new(1.454, 0.068, 0.064),
        ],
        28,
        true,
        true,
    );
    b.spawn_static(upper_torso, armor.clone(), Vec3::ZERO, Quat::IDENTITY);

    // True 3D V-cut pelvis & glute saddle (`y = 0.708..0.896`):
    // Groin/glute base dips to `0.708` while lateral hip cutouts arch steeply upward (`+0.128 * cos^2(theta)`),
    // framing the signature diagonal `/` and `\` dark hip separation in `3d-cam-third-person-robot.webp`.
    let pelvis = build_loft_mesh(
        &[
            LoftRing::new(0.716, 0.036, 0.066).with_hem_sculpt(0.118, 0.0, 0.0),
            LoftRing::new(0.708, 0.052, 0.082)
                .with_profile(0.086, 0.082, -0.002, 0.20)
                .with_hem_sculpt(0.126, 0.0, 0.0)
                .with_anatomy(0.0, 0.010, 0.0),
            LoftRing::new(0.768, 0.098, 0.104)
                .with_profile(0.108, 0.104, -0.003, 0.24)
                .with_hem_sculpt(0.096, 0.0, 0.0)
                .with_anatomy(0.0, 0.012, 0.0),
            LoftRing::new(0.848, 0.146, 0.114)
                .with_profile(0.120, 0.112, 0.0, 0.30)
                .with_hem_sculpt(0.032, 0.0, 0.008)
                .with_anatomy(0.006, 0.010, 0.0),
            LoftRing::new(0.892, 0.154, 0.114)
                .with_profile(0.120, 0.112, 0.0, 0.30)
                .with_hem_sculpt(0.008, 0.0, 0.010),
            LoftRing::new(0.896, 0.132, 0.096).with_hem_sculpt(0.006, 0.0, 0.008),
        ],
        26,
        true,
        true,
    );
    b.spawn_static(pelvis, armor.clone(), Vec3::ZERO, Quat::IDENTITY);

    // Prominent 36-segment circular recessed royal-blue ShanHaiBi medallion (`r = 0.072m`) on upper back (`-Z`),
    // plus matching smaller circular recessed badge flush on front upper chest (`+Z`, zero protruding cylinder!).
    b.spawn_static(
        build_curved_medallion_disc(0.072, 1.85, 0.75, 36),
        back_emblem_mat.clone(),
        Vec3::new(0.0, 1.292, -0.123),
        Quat::from_rotation_y(PI) * Quat::from_rotation_x(-0.075),
    );
    b.spawn_static(
        build_curved_medallion_disc(0.038, 1.85, 0.75, 28),
        back_emblem_mat,
        Vec3::new(-0.058, 1.305, 0.160),
        Quat::from_rotation_y(-0.18) * Quat::from_rotation_x(-0.10),
    );

    // Compact dark mechanical neck collar (`y = 1.448..1.522`) + sculpted UE-Mannequin android head (`y = 1.495..1.795`).
    let neck_e = b.spawn_part(
        AvatarPartRole::Head,
        build_loft_mesh(
            &[
                LoftRing::new(1.448, 0.058, 0.056),
                LoftRing::new(1.486, 0.050, 0.050).with_anatomy(0.006, 0.006, 0.0),
                LoftRing::new(1.524, 0.052, 0.052),
            ],
            18,
            true,
            true,
        ),
        joint.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );
    let head_shell = build_loft_mesh(
        &[
            LoftRing::new(1.498, 0.054, 0.068)
                .with_profile(0.086, 0.054, 0.014, 0.14)
                .with_hem_sculpt(0.012, -0.016, 0.0)
                .with_anatomy(0.0, 0.0, 0.006),
            LoftRing::new(1.565, 0.088, 0.104)
                .with_profile(0.114, 0.098, 0.008, 0.14)
                .with_anatomy(0.0, 0.004, 0.008),
            LoftRing::new(1.645, 0.098, 0.116)
                .with_profile(0.120, 0.112, 0.004, 0.12)
                .with_anatomy(0.004, 0.004, 0.005),
            LoftRing::new(1.720, 0.090, 0.108).with_profile(0.108, 0.108, 0.0, 0.10),
            LoftRing::new(1.768, 0.060, 0.072),
            LoftRing::new(1.792, 0.020, 0.024),
        ],
        24,
        true,
        true,
    );
    b.attach(
        neck_e,
        head_shell,
        armor.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );
    // Flush white mechanical ear pods (`±X`) + narrow recessed front visor seam strictly inside cheek width (`rx = 0.050`).
    for side in [-1.0_f32, 1.0_f32] {
        let ear_pod = build_loft_mesh(
            &[
                LoftRing::new(1.588, 0.009, 0.018),
                LoftRing::new(1.622, 0.013, 0.024),
                LoftRing::new(1.656, 0.009, 0.018),
            ],
            12,
            true,
            true,
        );
        b.attach(
            neck_e,
            ear_pod,
            armor.clone(),
            Vec3::new(side * 0.092, 0.0, -0.006),
            Quat::IDENTITY,
        );
    }
    let visor_seam = build_loft_mesh(
        &[
            LoftRing::new(1.628, 0.046, 0.020).with_profile(0.032, 0.010, 0.090, 0.28),
            LoftRing::new(1.642, 0.050, 0.022).with_profile(0.034, 0.010, 0.091, 0.28),
            LoftRing::new(1.654, 0.046, 0.020).with_profile(0.032, 0.010, 0.090, 0.28),
        ],
        16,
        true,
        true,
    );
    b.attach(neck_e, visor_seam, visor, Vec3::ZERO, Quat::IDENTITY);

    // Sculpted deltoid/bicep/forearm gauntlets + articulated multi-finger mechanical hands (`LeftArm`, `RightArm`)
    // with inward-beveled angled armor cuffs so ZERO flat white horizontal tin-can discs appear around joints.
    for (upper_role, lower_role, sx, side_sign) in [
        (
            AvatarPartRole::LeftArm,
            AvatarPartRole::LeftForearm,
            -0.232_f32,
            -1.0_f32,
        ),
        (
            AvatarPartRole::RightArm,
            AvatarPartRole::RightForearm,
            0.232_f32,
            1.0_f32,
        ),
    ] {
        let deltoid = build_loft_mesh(
            &[
                LoftRing::new(-0.088, 0.046, 0.054).with_offset_x(side_sign * 0.012),
                LoftRing::new(-0.082, 0.058, 0.066)
                    .with_offset_x(side_sign * 0.014)
                    .with_hem_sculpt(-0.016, 0.0, 0.0),
                LoftRing::new(-0.020, 0.068, 0.074)
                    .with_offset_x(side_sign * 0.010)
                    .with_hem_sculpt(-0.010, 0.0, 0.0),
                LoftRing::new(0.036, 0.054, 0.060).with_offset_x(-side_sign * 0.006),
                LoftRing::new(0.062, 0.022, 0.026).with_offset_x(-side_sign * 0.018),
            ],
            18,
            true,
            true,
        );
        let bicep = build_loft_mesh(
            &[
                LoftRing::new(-0.228, 0.028, 0.030).with_hem_sculpt(0.0, -0.014, 0.0),
                LoftRing::new(-0.234, 0.042, 0.046).with_hem_sculpt(0.0, -0.016, 0.0),
                LoftRing::new(-0.180, 0.054, 0.058).with_profile(0.060, 0.056, 0.002, 0.20),
                LoftRing::new(-0.105, 0.060, 0.064).with_profile(0.064, 0.064, 0.0, 0.22),
                LoftRing::new(-0.048, 0.048, 0.052),
            ],
            18,
            true,
            true,
        );
        let forearm = build_loft_mesh(
            &[
                LoftRing::new(-0.236, 0.024, 0.028).with_hem_sculpt(0.004, 0.0, 0.0),
                LoftRing::new(-0.240, 0.035, 0.040)
                    .with_profile(0.040, 0.040, 0.0, 0.24)
                    .with_hem_sculpt(0.006, 0.0, 0.0),
                LoftRing::new(-0.165, 0.046, 0.052).with_profile(0.050, 0.054, -0.002, 0.24),
                LoftRing::new(-0.085, 0.054, 0.060).with_profile(0.056, 0.062, -0.003, 0.22),
                LoftRing::new(-0.020, 0.044, 0.050).with_hem_sculpt(0.0, -0.018, 0.014),
                LoftRing::new(-0.014, 0.030, 0.034).with_hem_sculpt(0.0, -0.016, 0.012),
            ],
            18,
            true,
            true,
        );
        let palm = build_loft_mesh(
            &[
                LoftRing::new(-0.322, 0.016, 0.034).with_profile(0.036, 0.032, 0.002, 0.38),
                LoftRing::new(-0.286, 0.020, 0.038).with_profile(0.040, 0.034, 0.002, 0.36),
                LoftRing::new(-0.258, 0.022, 0.030),
            ],
            14,
            true,
            true,
        );
        let thumb = build_loft_mesh(
            &[
                LoftRing::new(-0.334, 0.007, 0.009),
                LoftRing::new(-0.304, 0.010, 0.012),
                LoftRing::new(-0.276, 0.012, 0.014),
            ],
            10,
            true,
            true,
        );

        let arm_splay = Quat::from_rotation_z(side_sign * 0.062);
        let shoulder_e = b.spawn_articulated_chain_rot(
            upper_role,
            Vec3::new(sx, 1.335, 0.0),
            arm_splay,
            Sphere::new(0.042).into(),
            joint.clone(),
            vec![
                (deltoid, armor.clone(), Vec3::ZERO, Quat::IDENTITY),
                (bicep, armor.clone(), Vec3::ZERO, Quat::IDENTITY),
            ],
        );
        let elbow_e = b.spawn_part_under(
            shoulder_e,
            lower_role,
            Sphere::new(0.035).into(),
            joint.clone(),
            Vec3::new(0.0, -0.262, 0.0),
            Quat::IDENTITY,
        );
        b.attach(
            elbow_e,
            forearm,
            armor.clone(),
            Vec3::new(0.0, 0.0, 0.006),
            Quat::from_rotation_x(-0.04),
        );
        b.attach(
            elbow_e,
            Sphere::new(0.024).into(),
            joint.clone(),
            Vec3::new(0.0, -0.252, 0.012),
            Quat::IDENTITY,
        );
        b.attach(
            elbow_e,
            palm,
            armor.clone(),
            Vec3::new(side_sign * 0.004, 0.0, 0.014),
            Quat::IDENTITY,
        );
        b.attach(
            elbow_e,
            thumb,
            armor.clone(),
            Vec3::new(-side_sign * 0.012, 0.0, 0.044),
            Quat::from_rotation_x(-0.18) * Quat::from_rotation_z(-side_sign * 0.16),
        );
        for (fz, flen) in [
            (0.024_f32, 0.044_f32),
            (0.009, 0.050),
            (-0.006, 0.045),
            (-0.019, 0.038),
        ] {
            let finger = build_loft_mesh(
                &[
                    LoftRing::new(-0.320 - flen, 0.006, 0.0075).with_offset_x(-side_sign * 0.014),
                    LoftRing::new(-0.320 - flen * 0.45, 0.008, 0.009)
                        .with_offset_x(-side_sign * 0.005),
                    LoftRing::new(-0.319, 0.009, 0.0095),
                ],
                10,
                true,
                true,
            );
            b.attach(
                elbow_e,
                finger,
                armor.clone(),
                Vec3::new(side_sign * 0.004, 0.0, fz),
                Quat::IDENTITY,
            );
        }
    }

    // Heroic A-stance sculpted legs (`LeftLeg`, `RightLeg`) with high-swept outer trochanter hip crests
    // matching the diagonal pelvis V-cut, contoured calves, and flat-planted multi-plate mechanical boots.
    for (hip_role, knee_role, lx, side_sign) in [
        (
            AvatarPartRole::LeftLeg,
            AvatarPartRole::LeftShin,
            -0.106_f32,
            -1.0_f32,
        ),
        (
            AvatarPartRole::RightLeg,
            AvatarPartRole::RightShin,
            0.106_f32,
            1.0_f32,
        ),
    ] {
        let leg_splay_rad = 0.078_f32;
        let thigh = build_loft_mesh(
            &[
                LoftRing::new(-0.322, 0.036, 0.040).with_hem_sculpt(0.0, 0.012, 0.0),
                LoftRing::new(-0.328, 0.052, 0.056).with_hem_sculpt(0.0, 0.014, 0.0),
                LoftRing::new(-0.245, 0.074, 0.080).with_profile(0.084, 0.078, 0.003, 0.18),
                LoftRing::new(-0.135, 0.088, 0.096).with_profile(0.100, 0.092, 0.004, 0.22),
                LoftRing::new(-0.038, 0.082, 0.092)
                    .with_profile(0.094, 0.088, 0.002, 0.20)
                    .with_offset_x(side_sign * 0.014),
                LoftRing::new(0.022, 0.048, 0.068)
                    .with_profile(0.070, 0.066, 0.0, 0.18)
                    .with_offset_x(side_sign * 0.036)
                    .with_hem_sculpt(0.028, 0.0, 0.0),
                LoftRing::new(0.058, 0.018, 0.036)
                    .with_offset_x(side_sign * 0.052)
                    .with_hem_sculpt(0.016, 0.0, 0.0),
            ],
            22,
            true,
            true,
        );
        let calf = build_loft_mesh(
            &[
                LoftRing::new(-0.332, 0.028, 0.032),
                LoftRing::new(-0.336, 0.040, 0.044).with_profile(0.046, 0.044, 0.002, 0.22),
                LoftRing::new(-0.255, 0.050, 0.056).with_profile(0.054, 0.058, -0.002, 0.20),
                LoftRing::new(-0.155, 0.068, 0.078).with_profile(0.066, 0.088, -0.008, 0.20),
                LoftRing::new(-0.088, 0.076, 0.086).with_profile(0.074, 0.094, -0.008, 0.20),
                LoftRing::new(-0.018, 0.050, 0.056).with_hem_sculpt(0.0, 0.018, 0.0),
                LoftRing::new(-0.012, 0.036, 0.040).with_hem_sculpt(0.0, 0.016, 0.0),
            ],
            22,
            true,
            true,
        );
        let boot = build_loft_mesh(
            &[
                LoftRing::new(-0.085, 0.056, 0.118).with_profile(0.148, 0.074, 0.036, 0.48),
                LoftRing::new(-0.052, 0.054, 0.106).with_profile(0.132, 0.070, 0.030, 0.42),
                LoftRing::new(-0.012, 0.044, 0.062)
                    .with_profile(0.072, 0.054, 0.008, 0.32)
                    .with_hem_sculpt(0.0, 0.010, 0.0),
            ],
            18,
            true,
            true,
        );

        let hip_e = b.spawn_articulated_chain_rot(
            hip_role,
            Vec3::new(lx, 0.785, 0.0),
            Quat::from_rotation_z(side_sign * leg_splay_rad),
            Sphere::new(0.050).into(),
            joint.clone(),
            vec![(thigh, armor.clone(), Vec3::ZERO, Quat::IDENTITY)],
        );
        let knee_e = b.spawn_part_under(
            hip_e,
            knee_role,
            Sphere::new(0.043).into(),
            joint.clone(),
            Vec3::new(0.0, -0.352, 0.0),
            Quat::IDENTITY,
        );
        b.attach(knee_e, calf, armor.clone(), Vec3::ZERO, Quat::IDENTITY);
        b.attach(
            knee_e,
            Sphere::new(0.033).into(),
            joint.clone(),
            Vec3::new(0.0, -0.348, 0.0),
            Quat::IDENTITY,
        );
        b.attach(
            knee_e,
            boot,
            armor.clone(),
            Vec3::new(0.0, -0.352, 0.0),
            Quat::from_rotation_z(-side_sign * leg_splay_rad)
                * Quat::from_rotation_y(-side_sign * 0.11),
        );
    }
}

fn spawn_ambulance_rig(b: &mut AvatarBuilder<'_, '_, '_>) {
    // Warm hospital ivory-white matching `3d-cam-third-person-ambulance.webp`
    let body_mat = StandardMaterial {
        base_color: Color::srgb(0.985, 0.972, 0.948),
        metallic: 0.02,
        reflectance: 0.50,
        perceptual_roughness: 0.24,
        emissive: LinearRgba::new(0.24, 0.232, 0.218, 1.0),
        clearcoat: 0.58,
        clearcoat_perceptual_roughness: 0.15,
        ..default()
    };
    let roof_rib_mat = StandardMaterial {
        base_color: Color::srgb(0.94, 0.95, 0.965),
        metallic: 0.14,
        perceptual_roughness: 0.22,
        emissive: LinearRgba::new(0.19, 0.195, 0.20, 1.0),
        clearcoat: 0.65,
        ..default()
    };
    let glass = StandardMaterial {
        base_color: Color::srgb(0.05, 0.08, 0.14),
        metallic: 0.35,
        perceptual_roughness: 0.05,
        clearcoat: 1.0,
        clearcoat_perceptual_roughness: 0.04,
        ..default()
    };
    let mirror_glass = StandardMaterial {
        base_color: Color::srgb(0.78, 0.82, 0.88),
        metallic: 0.95,
        perceptual_roughness: 0.05,
        ..default()
    };
    let bumper = StandardMaterial {
        base_color: Color::srgb(0.075, 0.082, 0.096),
        metallic: 0.22,
        perceptual_roughness: 0.52,
        ..default()
    };
    let lamp_housing = StandardMaterial {
        base_color: Color::srgb(0.16, 0.03, 0.04),
        metallic: 0.35,
        perceptual_roughness: 0.20,
        clearcoat: 0.85,
        ..default()
    };
    let headlight = StandardMaterial {
        base_color: Color::srgb(1.0, 0.98, 0.92),
        emissive: LinearRgba::new(2.2, 2.0, 1.6, 1.0),
        ..default()
    };
    let reverse_lamp = StandardMaterial {
        base_color: Color::srgb(0.90, 0.92, 0.96),
        emissive: LinearRgba::new(0.36, 0.38, 0.42, 1.0),
        metallic: 0.30,
        perceptual_roughness: 0.12,
        clearcoat: 0.95,
        ..default()
    };
    let taillight = StandardMaterial {
        base_color: Color::srgb(0.68, 0.04, 0.06),
        emissive: LinearRgba::new(0.72, 0.04, 0.04, 1.0),
        perceptual_roughness: 0.10,
        clearcoat: 1.0,
        ..default()
    };
    let red_badge = StandardMaterial {
        base_color: Color::srgb(0.82, 0.08, 0.10),
        emissive: LinearRgba::new(0.25, 0.02, 0.02, 1.0),
        perceptual_roughness: 0.28,
        ..default()
    };
    let chrome = StandardMaterial {
        base_color: Color::srgb(0.84, 0.87, 0.92),
        metallic: 0.88,
        perceptual_roughness: 0.16,
        ..default()
    };
    let beacon_blue = StandardMaterial {
        base_color: Color::srgb(0.015, 0.085, 0.48),
        emissive: LinearRgba::new(0.025, 0.11, 0.65, 1.0),
        metallic: 0.22,
        perceptual_roughness: 0.10,
        clearcoat: 1.0,
        ..default()
    };
    let beacon_silver = StandardMaterial {
        base_color: Color::srgb(0.76, 0.78, 0.82),
        emissive: LinearRgba::new(0.10, 0.105, 0.115, 1.0),
        metallic: 0.62,
        perceptual_roughness: 0.22,
        ..default()
    };
    let rear_door_tex = b.images.add(build_ambulance_rear_door_image());
    let rear_door_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(rear_door_tex.clone()),
        emissive: LinearRgba::new(0.24, 0.232, 0.218, 1.0),
        emissive_texture: Some(rear_door_tex),
        perceptual_roughness: 0.20,
        reflectance: 0.54,
        clearcoat: 0.68,
        clearcoat_perceptual_roughness: 0.10,
        ..default()
    };
    let side_livery_tex = b.images.add(build_ambulance_side_livery_image());
    let side_livery_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(side_livery_tex.clone()),
        emissive: LinearRgba::new(0.22, 0.214, 0.202, 1.0),
        emissive_texture: Some(side_livery_tex),
        perceptual_roughness: 0.24,
        clearcoat: 0.55,
        ..default()
    };
    let wheel_mat = StandardMaterial {
        base_color: Color::srgb(0.075, 0.082, 0.098),
        perceptual_roughness: 0.85,
        ..default()
    };

    let base_stations = [
        VehicleStation {
            z: -2.38,
            y_top: 2.12,
            y_crown: 2.08,
            y_shoulder: 1.95,
            y_belt: 0.98,
            y_sill: 0.34,
            y_bottom: 0.27,
            w_crown: 0.81,
            w_shoulder: 0.88,
            w_belt: 0.93,
            w_sill: 0.90,
        },
        VehicleStation {
            z: -1.85,
            y_top: 2.14,
            y_crown: 2.10,
            y_shoulder: 1.97,
            y_belt: 1.00,
            y_sill: 0.34,
            y_bottom: 0.27,
            w_crown: 0.82,
            w_shoulder: 0.90,
            w_belt: 0.95,
            w_sill: 0.92,
        },
        VehicleStation {
            z: -1.70,
            y_top: 2.14,
            y_crown: 2.10,
            y_shoulder: 1.97,
            y_belt: 1.00,
            y_sill: 0.68,
            y_bottom: 0.27,
            w_crown: 0.82,
            w_shoulder: 0.90,
            w_belt: 0.95,
            w_sill: 0.92,
        },
        VehicleStation {
            z: -0.98,
            y_top: 2.14,
            y_crown: 2.10,
            y_shoulder: 1.97,
            y_belt: 1.00,
            y_sill: 0.68,
            y_bottom: 0.27,
            w_crown: 0.82,
            w_shoulder: 0.90,
            w_belt: 0.95,
            w_sill: 0.92,
        },
        VehicleStation {
            z: -0.82,
            y_top: 2.14,
            y_crown: 2.10,
            y_shoulder: 1.97,
            y_belt: 1.00,
            y_sill: 0.34,
            y_bottom: 0.27,
            w_crown: 0.82,
            w_shoulder: 0.90,
            w_belt: 0.95,
            w_sill: 0.92,
        },
        VehicleStation {
            z: 0.78,
            y_top: 2.13,
            y_crown: 2.09,
            y_shoulder: 1.96,
            y_belt: 1.02,
            y_sill: 0.34,
            y_bottom: 0.27,
            w_crown: 0.80,
            w_shoulder: 0.89,
            w_belt: 0.94,
            w_sill: 0.91,
        },
        VehicleStation {
            z: 1.04,
            y_top: 2.03,
            y_crown: 1.98,
            y_shoulder: 1.83,
            y_belt: 1.02,
            y_sill: 0.68,
            y_bottom: 0.27,
            w_crown: 0.77,
            w_shoulder: 0.87,
            w_belt: 0.93,
            w_sill: 0.89,
        },
        VehicleStation {
            z: 1.78,
            y_top: 1.25,
            y_crown: 1.22,
            y_shoulder: 1.19,
            y_belt: 0.96,
            y_sill: 0.68,
            y_bottom: 0.27,
            w_crown: 0.77,
            w_shoulder: 0.85,
            w_belt: 0.92,
            w_sill: 0.88,
        },
        VehicleStation {
            z: 1.92,
            y_top: 1.21,
            y_crown: 1.18,
            y_shoulder: 1.14,
            y_belt: 0.92,
            y_sill: 0.34,
            y_bottom: 0.27,
            w_crown: 0.75,
            w_shoulder: 0.84,
            w_belt: 0.90,
            w_sill: 0.86,
        },
        VehicleStation {
            z: 2.46,
            y_top: 0.95,
            y_crown: 0.91,
            y_shoulder: 0.85,
            y_belt: 0.68,
            y_sill: 0.32,
            y_bottom: 0.25,
            w_crown: 0.67,
            w_shoulder: 0.77,
            w_belt: 0.84,
            w_sill: 0.79,
        },
    ];
    let stations = subdivide_vehicle_stations(&base_stations, 2);
    b.spawn_static(
        build_vehicle_hull_mesh(&stations),
        body_mat.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );

    // 9 stamped longitudinal corrugated roof ribs across the flat horizontal roof deck.
    for rx in [
        -0.58_f32, -0.435, -0.29, -0.145, 0.0, 0.145, 0.29, 0.435, 0.58,
    ] {
        b.spawn_static(
            Cuboid::new(0.044, 0.015, 2.44).into(),
            roof_rib_mat.clone(),
            Vec3::new(rx, 2.142, -0.80),
            Quat::IDENTITY,
        );
    }

    // Recessed matte wheel wells + flared arch trims (`z = -1.34`, `+1.44`).
    for &wz in &[-1.34_f32, 1.44_f32] {
        b.spawn_static(
            Cuboid::new(1.76, 0.52, 0.78).into(),
            bumper.clone(),
            Vec3::new(0.0, 0.44, wz),
            Quat::IDENTITY,
        );
        for &(side, rot_y) in &[(-0.905_f32, PI), (0.905_f32, 0.0_f32)] {
            b.spawn_static(
                build_wheel_arch_flare(0.39, 0.455, 0.08, 14),
                bumper.clone(),
                Vec3::new(side, 0.36, wz),
                Quat::from_rotation_y(rot_y),
            );
        }
    }

    // Conformal curved front cab windshield & cab side windows (`outward_m = 0.016` normal offset prevents hull bleed!).
    b.spawn_static(
        build_conformal_vehicle_glass(&stations, 1.04, 1.78, 0.86, 0.016),
        glass.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );
    for right_side in [false, true] {
        b.spawn_static(
            build_conformal_vehicle_side_panel(
                &stations, 0.88, 1.66, 0.32, 0.84, right_side, 0.006,
            ),
            glass.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
        // Conformal curved side EMS livery panels hugging the body flanks with ZERO floating gap!
        b.spawn_static(
            build_conformal_vehicle_side_panel(
                &stations, -2.28, 0.82, 0.04, 0.88, right_side, 0.005,
            ),
            side_livery_mat.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
    }

    // Detailed front bumper, 3-slat grille, chrome trim & red medical cross badge (`+Z`).
    b.spawn_static(
        Cuboid::new(1.72, 0.24, 0.18).into(),
        bumper.clone(),
        Vec3::new(0.0, 0.36, 2.48),
        Quat::IDENTITY,
    );
    b.spawn_static(
        Cuboid::new(0.94, 0.28, 0.05).into(),
        bumper.clone(),
        Vec3::new(0.0, 0.68, 2.46),
        Quat::IDENTITY,
    );
    for gy in [0.61_f32, 0.68, 0.75] {
        b.spawn_static(
            Cuboid::new(0.84, 0.022, 0.06).into(),
            chrome.clone(),
            Vec3::new(0.0, gy, 2.47),
            Quat::IDENTITY,
        );
    }
    b.spawn_static(
        Cuboid::new(0.09, 0.028, 0.068).into(),
        red_badge.clone(),
        Vec3::new(0.0, 0.68, 2.475),
        Quat::IDENTITY,
    );
    b.spawn_static(
        Cuboid::new(0.028, 0.09, 0.068).into(),
        red_badge,
        Vec3::new(0.0, 0.68, 2.475),
        Quat::IDENTITY,
    );

    // Stepped matte-black rear bumper threshold + contoured wrap-around lower corner bumper caps.
    b.spawn_static(
        Cuboid::new(1.74, 0.12, 0.14).into(),
        bumper.clone(),
        Vec3::new(0.0, 0.31, -2.40),
        Quat::IDENTITY,
    );
    for &(cx, cyaw) in &[(-0.845_f32, 0.14_f32), (0.845_f32, -0.14_f32)] {
        b.spawn_static(
            Cuboid::new(0.16, 0.26, 0.22).into(),
            bumper.clone(),
            Vec3::new(cx, 0.39, -2.345),
            Quat::from_rotation_y(cyaw),
        );
    }

    // Dual-arm wide-angle van cab mirrors with rear-facing mirror glass.
    for &(mx, sx, tilt) in &[
        (-1.00_f32, -0.92_f32, 0.18_f32),
        (1.00_f32, 0.92_f32, -0.18_f32),
    ] {
        for arm_y in [1.24_f32, 1.36_f32] {
            b.spawn_static(
                Cuboid::new(0.11, 0.024, 0.026).into(),
                bumper.clone(),
                Vec3::new(sx, arm_y, 1.54),
                Quat::IDENTITY,
            );
        }
        b.spawn_static(
            Cuboid::new(0.09, 0.22, 0.065).into(),
            bumper.clone(),
            Vec3::new(mx, 1.32, 1.54),
            Quat::from_rotation_y(tilt),
        );
        b.spawn_static(
            Cuboid::new(0.075, 0.19, 0.012).into(),
            mirror_glass.clone(),
            Vec3::new(mx, 1.32, 1.505),
            Quat::from_rotation_y(tilt),
        );
    }

    // Front headlights + sleek contoured D-pillar wrap-around ruby taillights (`y = 0.52..1.08`).
    for &lx in &[-0.64_f32, 0.64_f32] {
        b.spawn_static(
            Cuboid::new(0.26, 0.16, 0.06).into(),
            headlight.clone(),
            Vec3::new(lx, 0.72, 2.46),
            Quat::from_rotation_y(-lx.signum() * 0.14),
        );
        let sgn = lx.signum();
        let px = sgn * 0.858;
        let pyaw = -sgn * 0.22;
        // Continuous glossy ruby-red sculpted D-pillar taillight lens + flush clear-silver mid reverse lens band
        let lens_body = build_loft_mesh(
            &[
                LoftRing::new(-0.27, 0.048, 0.056).with_profile(0.056, 0.046, 0.0, 0.44),
                LoftRing::new(0.0, 0.054, 0.062).with_profile(0.062, 0.050, 0.0, 0.44),
                LoftRing::new(0.27, 0.044, 0.052).with_profile(0.052, 0.044, 0.0, 0.44),
            ],
            16,
            true,
            true,
        );
        b.spawn_static(
            lens_body,
            taillight.clone(),
            Vec3::new(px, 0.79, -2.356),
            Quat::from_rotation_y(pyaw),
        );
        b.spawn_static(
            Cuboid::new(0.088, 0.085, 0.032).into(),
            reverse_lamp.clone(),
            Vec3::new(px * 1.004, 0.785, -2.398),
            Quat::from_rotation_y(pyaw),
        );
        b.spawn_static(
            Cuboid::new(0.098, 0.56, 0.04).into(),
            lamp_housing.clone(),
            Vec3::new(px * 0.996, 0.79, -2.332),
            Quat::from_rotation_y(pyaw),
        );
        for hy in [0.68_f32, 1.44_f32] {
            b.spawn_static(
                Cuboid::new(0.042, 0.078, 0.042).into(),
                body_mat.clone(),
                Vec3::new(sgn * 0.792, hy, -2.392),
                Quat::IDENTITY,
            );
        }
    }

    // Wide portrait rear split barn doors (`1.56m x 1.66m`) spanning snugly between the narrow D-pillars!
    b.spawn_static(
        build_textured_panel_quad(1.56, 1.66),
        rear_door_mat,
        Vec3::new(0.0, 1.20, -2.388),
        Quat::from_rotation_y(PI),
    );
    b.spawn_static(
        Cuboid::new(0.24, 0.048, 0.055).into(),
        roof_rib_mat,
        Vec3::new(0.0, 2.055, -2.394),
        Quat::IDENTITY,
    );
    // True 3D hollow black stadium grab-handle ring on right barn door (`u = 0.578, v = 0.625` -> `x = -0.122, y = 0.992`).
    b.spawn_static(
        build_stadium_handle_ring(0.022, 0.056, 0.0095),
        bumper.clone(),
        Vec3::new(-0.122, 0.992, -2.400),
        Quat::IDENTITY,
    );
    b.spawn_static(
        Cuboid::new(0.54, 0.028, 0.034).into(),
        bumper.clone(),
        Vec3::new(0.371, 0.810, -2.402),
        Quat::IDENTITY,
    );

    // Prominent 3D beveled hexagonal cobalt-sapphire / brushed-silver / cobalt-sapphire roof emergency lightbar
    // matching `3d-cam-third-person-ambulance.webp` (`width = 1.48m, bar height = 0.156m` at `y = 2.255`).
    for &bx in &[-0.44_f32, 0.44_f32] {
        b.spawn_static(
            Cuboid::new(0.042, 0.085, 0.11).into(),
            bumper.clone(),
            Vec3::new(bx, 2.175, 0.36),
            Quat::IDENTITY,
        );
    }
    let center_speaker = build_loft_mesh(
        &[
            LoftRing::new(-0.24, 0.078, 0.135).with_profile(0.135, 0.135, 0.0, 0.55),
            LoftRing::new(0.24, 0.078, 0.135).with_profile(0.135, 0.135, 0.0, 0.55),
        ],
        8,
        true,
        true,
    );
    b.spawn_static(
        center_speaker,
        beacon_silver,
        Vec3::new(0.0, 2.255, 0.36),
        Quat::from_rotation_z(FRAC_PI_2),
    );
    for &sgn in &[-1.0_f32, 1.0_f32] {
        let wedge_module = build_loft_mesh(
            &[
                LoftRing::new(0.0, 0.078, 0.136).with_profile(0.136, 0.136, 0.0, 0.55),
                LoftRing::new(0.39, 0.078, 0.136).with_profile(0.136, 0.136, 0.0, 0.55),
                LoftRing::new(0.51, 0.036, 0.056).with_profile(0.056, 0.056, 0.0, 0.25),
            ],
            8,
            true,
            true,
        );
        b.spawn_static(
            wedge_module,
            beacon_blue.clone(),
            Vec3::new(sgn * 0.235, 2.255, 0.36),
            Quat::from_rotation_z(-sgn * FRAC_PI_2),
        );
        b.spawn_part(
            AvatarPartRole::BeaconLight,
            Cuboid::new(0.08, 0.06, 0.06).into(),
            headlight.clone(),
            Vec3::new(sgn * 0.46, 2.255, 0.36),
            Quat::IDENTITY,
        );
    }

    spawn_detailed_wheels(b, wheel_mat, chrome, bumper, 0.875, 1.44, -1.34, 0.36);
}

fn spawn_black_car_rig(b: &mut AvatarBuilder<'_, '_, '_>) {
    let paint = StandardMaterial {
        base_color: Color::srgb(0.016, 0.018, 0.024),
        metallic: 0.08,
        reflectance: 0.62,
        perceptual_roughness: 0.10,
        clearcoat: 1.0,
        clearcoat_perceptual_roughness: 0.035,
        ..default()
    };
    let glass = StandardMaterial {
        base_color: Color::srgb(0.022, 0.032, 0.054),
        metallic: 0.16,
        reflectance: 0.66,
        perceptual_roughness: 0.035,
        clearcoat: 1.0,
        clearcoat_perceptual_roughness: 0.025,
        ..default()
    };
    let mirror_glass = StandardMaterial {
        base_color: Color::srgb(0.80, 0.84, 0.90),
        metallic: 0.96,
        perceptual_roughness: 0.04,
        ..default()
    };
    let trim_dark = StandardMaterial {
        base_color: Color::srgb(0.055, 0.062, 0.076),
        metallic: 0.38,
        perceptual_roughness: 0.38,
        ..default()
    };
    let chrome = StandardMaterial {
        base_color: Color::srgb(0.82, 0.85, 0.90),
        metallic: 0.92,
        perceptual_roughness: 0.14,
        ..default()
    };
    let taillight_solid = StandardMaterial {
        base_color: Color::srgb(0.92, 0.03, 0.04),
        emissive: LinearRgba::new(1.65, 0.03, 0.03, 1.0),
        clearcoat: 0.95,
        ..default()
    };
    let taillight_tex = b.images.add(build_sedan_taillight_image());
    let taillight_bar_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(taillight_tex.clone()),
        emissive: LinearRgba::new(1.85, 0.55, 0.42, 1.0),
        emissive_texture: Some(taillight_tex),
        perceptual_roughness: 0.08,
        clearcoat: 1.0,
        ..default()
    };
    let plate_tex = b.images.add(build_license_plate_image("888888"));
    let plate_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(plate_tex),
        perceptual_roughness: 0.28,
        emissive: LinearRgba::new(0.03, 0.06, 0.14, 1.0),
        ..default()
    };
    let wheel_mat = StandardMaterial {
        base_color: Color::srgb(0.048, 0.055, 0.072),
        perceptual_roughness: 0.80,
        ..default()
    };

    let base_stations = [
        VehicleStation {
            z: -2.42,
            y_top: 0.54,
            y_crown: 0.52,
            y_shoulder: 0.48,
            y_belt: 0.42,
            y_sill: 0.24,
            y_bottom: 0.20,
            w_crown: 0.68,
            w_shoulder: 0.82,
            w_belt: 0.88,
            w_sill: 0.80,
        },
        VehicleStation {
            z: -2.32,
            y_top: 0.78,
            y_crown: 0.75,
            y_shoulder: 0.70,
            y_belt: 0.58,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.64,
            w_shoulder: 0.83,
            w_belt: 0.92,
            w_sill: 0.84,
        },
        VehicleStation {
            z: -2.08,
            y_top: 0.90,
            y_crown: 0.86,
            y_shoulder: 0.81,
            y_belt: 0.70,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.61,
            w_shoulder: 0.82,
            w_belt: 0.96,
            w_sill: 0.88,
        },
        VehicleStation {
            z: -1.72,
            y_top: 1.06,
            y_crown: 1.01,
            y_shoulder: 0.89,
            y_belt: 0.77,
            y_sill: 0.58,
            y_bottom: 0.20,
            w_crown: 0.57,
            w_shoulder: 0.78,
            w_belt: 0.98,
            w_sill: 0.90,
        },
        VehicleStation {
            z: -1.06,
            y_top: 1.31,
            y_crown: 1.25,
            y_shoulder: 0.93,
            y_belt: 0.80,
            y_sill: 0.58,
            y_bottom: 0.20,
            w_crown: 0.54,
            w_shoulder: 0.75,
            w_belt: 0.97,
            w_sill: 0.90,
        },
        VehicleStation {
            z: -0.90,
            y_top: 1.35,
            y_crown: 1.29,
            y_shoulder: 0.94,
            y_belt: 0.80,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.54,
            w_shoulder: 0.75,
            w_belt: 0.95,
            w_sill: 0.89,
        },
        VehicleStation {
            z: -0.16,
            y_top: 1.37,
            y_crown: 1.31,
            y_shoulder: 0.94,
            y_belt: 0.79,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.54,
            w_shoulder: 0.75,
            w_belt: 0.95,
            w_sill: 0.89,
        },
        VehicleStation {
            z: 0.42,
            y_top: 1.32,
            y_crown: 1.26,
            y_shoulder: 0.92,
            y_belt: 0.78,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.55,
            w_shoulder: 0.76,
            w_belt: 0.94,
            w_sill: 0.88,
        },
        VehicleStation {
            z: 0.94,
            y_top: 0.85,
            y_crown: 0.82,
            y_shoulder: 0.79,
            y_belt: 0.74,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.63,
            w_shoulder: 0.80,
            w_belt: 0.94,
            w_sill: 0.88,
        },
        VehicleStation {
            z: 1.06,
            y_top: 0.83,
            y_crown: 0.80,
            y_shoulder: 0.77,
            y_belt: 0.72,
            y_sill: 0.58,
            y_bottom: 0.20,
            w_crown: 0.63,
            w_shoulder: 0.80,
            w_belt: 0.94,
            w_sill: 0.88,
        },
        VehicleStation {
            z: 1.70,
            y_top: 0.73,
            y_crown: 0.69,
            y_shoulder: 0.66,
            y_belt: 0.60,
            y_sill: 0.56,
            y_bottom: 0.20,
            w_crown: 0.59,
            w_shoulder: 0.78,
            w_belt: 0.92,
            w_sill: 0.86,
        },
        VehicleStation {
            z: 1.84,
            y_top: 0.69,
            y_crown: 0.65,
            y_shoulder: 0.62,
            y_belt: 0.56,
            y_sill: 0.23,
            y_bottom: 0.20,
            w_crown: 0.57,
            w_shoulder: 0.76,
            w_belt: 0.90,
            w_sill: 0.84,
        },
        VehicleStation {
            z: 2.38,
            y_top: 0.52,
            y_crown: 0.49,
            y_shoulder: 0.46,
            y_belt: 0.40,
            y_sill: 0.20,
            y_bottom: 0.18,
            w_crown: 0.48,
            w_shoulder: 0.68,
            w_belt: 0.81,
            w_sill: 0.75,
        },
    ];
    let stations = subdivide_vehicle_stations(&base_stations, 3);
    b.spawn_static(
        build_vehicle_hull_mesh(&stations),
        paint.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );

    // Conformal curved fastback rear glass, front windshield & coupe side greenhouse windows (ZERO clipping facets!).
    b.spawn_static(
        build_conformal_vehicle_glass(&stations, 0.42, 0.94, 0.84, 0.015),
        glass.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );
    b.spawn_static(
        build_conformal_vehicle_glass(&stations, -2.06, -0.84, 0.80, 0.015),
        glass.clone(),
        Vec3::ZERO,
        Quat::IDENTITY,
    );
    for (right_side, cx_trim, tilt_z) in
        [(false, -0.665_f32, -0.58_f32), (true, 0.665_f32, 0.58_f32)]
    {
        b.spawn_static(
            build_conformal_vehicle_side_panel(
                &stations, -1.28, 0.68, 0.52, 0.94, right_side, 0.005,
            ),
            glass.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
        b.spawn_static(
            Cuboid::new(0.012, 0.012, 1.34).into(),
            chrome.clone(),
            Vec3::new(cx_trim, 0.98, -0.32),
            Quat::from_rotation_z(tilt_z * 0.08) * Quat::from_rotation_x(-0.04),
        );
    }
    b.spawn_static(
        Cuboid::new(0.46, 0.014, 0.018).into(),
        taillight_solid.clone(),
        Vec3::new(0.0, 1.326, -0.98),
        Quat::from_rotation_x(1.18),
    );

    // Sleek angled door-mounted wing mirrors with bright silver rear-facing mirror glass.
    for &(mx, sx, syaw, rot_z) in &[
        (-0.975_f32, -0.855_f32, 0.24_f32, -0.32_f32),
        (0.975_f32, 0.855_f32, -0.24_f32, 0.32_f32),
    ] {
        b.spawn_static(
            Cylinder::new(0.014, 0.14).into(),
            paint.clone(),
            Vec3::new(sx, 0.885, 0.48),
            Quat::from_rotation_z(FRAC_PI_2 + rot_z),
        );
        b.spawn_static(
            build_loft_mesh(
                &[
                    LoftRing::new(-0.032, 0.076, 0.040).with_profile(0.050, 0.028, 0.008, 0.32),
                    LoftRing::new(0.0, 0.092, 0.046).with_profile(0.058, 0.032, 0.010, 0.32),
                    LoftRing::new(0.030, 0.068, 0.036).with_profile(0.044, 0.024, 0.008, 0.32),
                ],
                14,
                true,
                true,
            ),
            paint.clone(),
            Vec3::new(mx, 0.922, 0.48),
            Quat::from_rotation_y(syaw),
        );
        b.spawn_static(
            Cuboid::new(0.138, 0.050, 0.010).into(),
            mirror_glass.clone(),
            Vec3::new(mx, 0.922, 0.456),
            Quat::from_rotation_y(syaw),
        );
    }

    for &wz in &[-1.39_f32, 1.36_f32] {
        b.spawn_static(
            Cuboid::new(1.80, 0.48, 0.72).into(),
            trim_dark.clone(),
            Vec3::new(0.0, 0.38, wz),
            Quat::IDENTITY,
        );
        for &(side, rot_y) in &[(-0.920_f32, PI), (0.920_f32, 0.0_f32)] {
            b.spawn_static(
                build_wheel_arch_flare(0.35, 0.415, 0.075, 14),
                paint.clone(),
                Vec3::new(side, 0.33, wz),
                Quat::from_rotation_y(rot_y),
            );
        }
    }

    // Audi A7 Sportback full-width curved LED taillight signature (`build_sedan_taillight_image`)
    // + wrap-around ruby quarter-panel wing tips, trunk spoiler lip, plate alcove & lower diffuser!
    b.spawn_static(
        Cuboid::new(1.36, 0.032, 0.06).into(),
        paint.clone(),
        Vec3::new(0.0, 0.792, -2.31),
        Quat::from_rotation_x(0.18),
    );
    b.spawn_static(
        build_textured_panel_quad(1.54, 0.140),
        taillight_bar_mat,
        Vec3::new(0.0, 0.705, -2.375),
        Quat::from_rotation_y(PI) * Quat::from_rotation_x(-0.08),
    );
    for &(tx, tyaw) in &[(-0.74_f32, 0.42_f32), (0.74_f32, -0.42_f32)] {
        b.spawn_static(
            Cuboid::new(0.11, 0.056, 0.032).into(),
            taillight_solid.clone(),
            Vec3::new(tx, 0.708, -2.338),
            Quat::from_rotation_y(tyaw),
        );
        b.spawn_static(
            Cuboid::new(0.24, 0.016, 0.035).into(),
            taillight_solid.clone(),
            Vec3::new(tx * 0.82, 0.275, -2.426),
            Quat::from_rotation_y(tyaw * 0.35),
        );
        b.spawn_static(
            Cuboid::new(0.20, 0.042, 0.042).into(),
            trim_dark.clone(),
            Vec3::new(tx * 0.78, 0.238, -2.422),
            Quat::IDENTITY,
        );
    }
    b.spawn_static(
        build_textured_panel_quad(0.45, 0.135),
        plate_mat,
        Vec3::new(0.0, 0.535, -2.432),
        Quat::from_rotation_y(PI),
    );
    b.spawn_static(
        Cuboid::new(1.58, 0.11, 0.08).into(),
        trim_dark.clone(),
        Vec3::new(0.0, 0.255, -2.395),
        Quat::from_rotation_x(0.14),
    );

    // Front splitter, hexagonal Singleframe dark grille & chrome surround, angled LED matrix headlights (`+Z`).
    b.spawn_static(
        Cuboid::new(1.56, 0.055, 0.12).into(),
        trim_dark.clone(),
        Vec3::new(0.0, 0.21, 2.38),
        Quat::IDENTITY,
    );
    b.spawn_static(
        Cuboid::new(0.92, 0.19, 0.06).into(),
        chrome.clone(),
        Vec3::new(0.0, 0.35, 2.37),
        Quat::IDENTITY,
    );
    b.spawn_static(
        Cuboid::new(0.86, 0.16, 0.07).into(),
        trim_dark.clone(),
        Vec3::new(0.0, 0.35, 2.38),
        Quat::IDENTITY,
    );
    for &(lx, lyaw) in &[(-0.54_f32, 0.26_f32), (0.54_f32, -0.26_f32)] {
        b.spawn_static(
            Cuboid::new(0.28, 0.054, 0.05).into(),
            StandardMaterial {
                base_color: Color::srgb(0.95, 0.98, 1.0),
                emissive: LinearRgba::new(2.4, 2.6, 3.0, 1.0),
                ..default()
            },
            Vec3::new(lx, 0.435, 2.30),
            Quat::from_rotation_y(lyaw),
        );
    }

    spawn_detailed_wheels(b, wheel_mat, chrome, trim_dark, 0.885, 1.36, -1.39, 0.33);
}

fn spawn_balloon_rig(b: &mut AvatarBuilder<'_, '_, '_>) {
    let envelope_tex = b.images.add(build_balloon_envelope_image(20));
    let envelope_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(envelope_tex.clone()),
        emissive: LinearRgba::new(0.14, 0.11, 0.09, 1.0),
        emissive_texture: Some(envelope_tex),
        diffuse_transmission: 0.32,
        thickness: 0.20,
        perceptual_roughness: 0.46,
        cull_mode: None,
        ..default()
    };
    let wicker_tex = b.images.add(build_wicker_basket_image());
    let wicker_mat = StandardMaterial {
        base_color: Color::srgb(0.76, 0.56, 0.40),
        base_color_texture: Some(wicker_tex.clone()),
        emissive: LinearRgba::new(0.035, 0.024, 0.016, 1.0),
        emissive_texture: Some(wicker_tex),
        perceptual_roughness: 0.80,
        ..default()
    };
    let basket_interior = StandardMaterial {
        base_color: Color::srgb(0.11, 0.065, 0.04),
        perceptual_roughness: 0.90,
        cull_mode: None,
        ..default()
    };
    let leather = StandardMaterial {
        base_color: Color::srgb(0.18, 0.095, 0.055),
        perceptual_roughness: 0.42,
        ..default()
    };
    let silver_cable = StandardMaterial {
        base_color: Color::srgb(0.72, 0.75, 0.80),
        metallic: 0.82,
        perceptual_roughness: 0.24,
        ..default()
    };
    let outer_flame = StandardMaterial {
        base_color: Color::srgb(1.0, 0.68, 0.18),
        emissive: LinearRgba::new(3.2, 1.45, 0.22, 1.0),
        ..default()
    };
    let inner_flame = StandardMaterial {
        base_color: Color::srgb(0.98, 0.99, 1.0),
        emissive: LinearRgba::new(2.8, 3.0, 3.6, 1.0),
        ..default()
    };

    b.spawn_part(
        AvatarPartRole::Head,
        build_balloon_envelope_mesh(20, 44),
        envelope_mat,
        Vec3::ZERO,
        Quat::IDENTITY,
    );

    // Compact OPEN-TOP hollow dark woven wicker gondola basket (`y = 0.04..0.44, r = 0.23..0.26`):
    // `cap_top = false` + shaded hollow interior cavity & dark floor so ZERO flat beige drumhead lid covers the top!
    let basket_outer = build_loft_mesh(
        &[
            LoftRing::new(0.04, 0.23, 0.23).with_profile(0.23, 0.23, 0.0, 0.78),
            LoftRing::new(0.24, 0.25, 0.25).with_profile(0.25, 0.25, 0.0, 0.78),
            LoftRing::new(0.44, 0.26, 0.26).with_profile(0.26, 0.26, 0.0, 0.80),
        ],
        20,
        true,
        false,
    );
    b.spawn_static(basket_outer, wicker_mat, Vec3::ZERO, Quat::IDENTITY);
    let basket_inner = build_loft_mesh(
        &[
            LoftRing::new(0.08, 0.21, 0.21).with_profile(0.21, 0.21, 0.0, 0.76),
            LoftRing::new(0.435, 0.235, 0.235).with_profile(0.235, 0.235, 0.0, 0.78),
        ],
        20,
        true,
        false,
    );
    b.spawn_static(basket_inner, basket_interior, Vec3::ZERO, Quat::IDENTITY);

    for &(rx, rz, w, d) in &[
        (0.0_f32, 0.25_f32, 0.52_f32, 0.045_f32),
        (0.0, -0.25, 0.52, 0.045),
        (0.25, 0.0, 0.045, 0.52),
        (-0.25, 0.0, 0.045, 0.52),
    ] {
        b.spawn_static(
            Cuboid::new(w, 0.042, d).into(),
            leather.clone(),
            Vec3::new(rx, 0.446, rz),
            Quat::IDENTITY,
        );
    }

    b.spawn_static(
        Cylinder::new(0.055, 0.05).into(),
        silver_cable.clone(),
        Vec3::new(0.0, 0.72, 0.0),
        Quat::IDENTITY,
    );
    for &(ux, uz) in &[
        (-0.22_f32, -0.22_f32),
        (0.22, -0.22),
        (-0.22, 0.22),
        (0.22, 0.22),
    ] {
        let a = Vec3::new(ux, 0.45, uz);
        let top = Vec3::new(ux * 1.06, 0.92, uz * 1.06);
        let dir = top - a;
        b.spawn_static(
            Cylinder::new(0.0075, dir.length()).into(),
            silver_cable.clone(),
            (a + top) * 0.5,
            Quat::from_rotation_arc(Vec3::Y, dir.normalize_or(Vec3::Y)),
        );
        let mid_post = Vec3::new(ux * 1.03, 0.72, uz * 1.03);
        let burner_anchor = Vec3::new(0.0, 0.72, 0.0);
        let strut_dir = burner_anchor - mid_post;
        b.spawn_static(
            Cylinder::new(0.005, strut_dir.length()).into(),
            silver_cable.clone(),
            (mid_post + burner_anchor) * 0.5,
            Quat::from_rotation_arc(Vec3::Y, strut_dir.normalize_or(Vec3::Y)),
        );
    }

    let flame_e = b.spawn_part(
        AvatarPartRole::BurnerFlame,
        build_loft_mesh(
            &[
                LoftRing::new(-0.08, 0.032, 0.032),
                LoftRing::new(-0.02, 0.072, 0.072),
                LoftRing::new(0.06, 0.056, 0.056),
                LoftRing::new(0.14, 0.012, 0.012),
            ],
            14,
            true,
            true,
        ),
        outer_flame,
        Vec3::new(0.0, 0.82, 0.0),
        Quat::IDENTITY,
    );
    b.attach(
        flame_e,
        Sphere::new(0.044).into(),
        inner_flame,
        Vec3::new(0.0, -0.02, 0.0),
        Quat::IDENTITY,
    );
}

fn spawn_worker_rig(b: &mut AvatarBuilder<'_, '_, '_>) {
    let suit = StandardMaterial {
        base_color: Color::srgb(0.072, 0.075, 0.084),
        metallic: 0.03,
        reflectance: 0.38,
        perceptual_roughness: 0.48,
        emissive: LinearRgba::new(0.008, 0.0085, 0.010, 1.0),
        ..default()
    };
    let suit_lapel = StandardMaterial {
        base_color: Color::srgb(0.088, 0.092, 0.104),
        metallic: 0.05,
        reflectance: 0.44,
        perceptual_roughness: 0.40,
        ..default()
    };
    let shirt = StandardMaterial {
        base_color: Color::srgb(0.96, 0.97, 0.99),
        perceptual_roughness: 0.42,
        emissive: LinearRgba::new(0.07, 0.075, 0.085, 1.0),
        ..default()
    };
    let tie = StandardMaterial {
        base_color: Color::srgb(0.10, 0.18, 0.34),
        perceptual_roughness: 0.36,
        ..default()
    };
    let skin = StandardMaterial {
        base_color: Color::srgb(0.87, 0.67, 0.53),
        perceptual_roughness: 0.52,
        diffuse_transmission: 0.16,
        emissive: LinearRgba::new(0.034, 0.021, 0.014, 1.0),
        ..default()
    };
    let head_tex = b.images.add(build_worker_head_image());
    let head_mat = StandardMaterial {
        base_color: Color::WHITE,
        base_color_texture: Some(head_tex.clone()),
        perceptual_roughness: 0.54,
        diffuse_transmission: 0.12,
        emissive: LinearRgba::new(0.030, 0.022, 0.018, 1.0),
        emissive_texture: Some(head_tex),
        ..default()
    };
    let shoe = StandardMaterial {
        base_color: Color::srgb(0.040, 0.042, 0.050),
        perceptual_roughness: 0.18,
        clearcoat: 0.65,
        ..default()
    };

    let blazer = build_loft_mesh(
        &[
            LoftRing::new(0.675, 0.168, 0.110)
                .with_profile(0.112, 0.110, -0.002, 0.24)
                .with_hem_sculpt(0.008, -0.006, 0.0)
                .with_anatomy(0.008, 0.008, 0.0),
            LoftRing::new(0.840, 0.156, 0.102)
                .with_profile(0.106, 0.102, 0.0, 0.22)
                .with_anatomy(0.006, 0.006, 0.0),
            LoftRing::new(1.015, 0.148, 0.096)
                .with_profile(0.100, 0.094, 0.0, 0.20)
                .with_anatomy(0.006, 0.006, 0.0),
            LoftRing::new(1.185, 0.178, 0.110)
                .with_profile(0.116, 0.108, 0.002, 0.22)
                .with_anatomy(0.008, 0.005, 0.0),
            LoftRing::new(1.335, 0.208, 0.112)
                .with_profile(0.114, 0.110, 0.0, 0.22)
                .with_hem_sculpt(-0.010, -0.006, 0.0),
            LoftRing::new(1.395, 0.152, 0.092).with_hem_sculpt(-0.008, -0.008, 0.0),
            LoftRing::new(1.432, 0.072, 0.068).with_hem_sculpt(0.0, -0.008, 0.0),
        ],
        26,
        true,
        true,
    );
    b.spawn_static(blazer, suit.clone(), Vec3::ZERO, Quat::IDENTITY);

    let shirt_collar = build_loft_mesh(
        &[
            LoftRing::new(1.428, 0.068, 0.065).with_hem_sculpt(0.0, -0.006, 0.0),
            LoftRing::new(1.445, 0.064, 0.062).with_hem_sculpt(0.0, -0.006, 0.0),
            LoftRing::new(1.454, 0.060, 0.059),
        ],
        20,
        false,
        true,
    );
    b.spawn_static(shirt_collar, shirt.clone(), Vec3::ZERO, Quat::IDENTITY);

    // Front V-shirt bib, tapered silk tie + knot, notched suit lapels & buttons (`+Z` 180° orbit expressiveness!).
    let v_shirt = build_loft_mesh(
        &[
            LoftRing::new(1.10, 0.014, 0.020).with_profile(0.024, 0.014, 0.098, 0.30),
            LoftRing::new(1.26, 0.044, 0.026).with_profile(0.030, 0.016, 0.102, 0.32),
            LoftRing::new(1.41, 0.058, 0.024).with_profile(0.026, 0.016, 0.078, 0.28),
        ],
        14,
        true,
        true,
    );
    b.spawn_static(v_shirt, shirt.clone(), Vec3::ZERO, Quat::IDENTITY);
    let silk_tie = build_loft_mesh(
        &[
            LoftRing::new(1.08, 0.004, 0.008).with_profile(0.010, 0.006, 0.108, 0.25),
            LoftRing::new(1.13, 0.020, 0.010).with_profile(0.012, 0.008, 0.112, 0.35),
            LoftRing::new(1.36, 0.013, 0.010).with_profile(0.012, 0.008, 0.106, 0.35),
            LoftRing::new(1.41, 0.018, 0.012).with_profile(0.014, 0.008, 0.090, 0.35),
        ],
        12,
        true,
        true,
    );
    b.spawn_static(silk_tie, tie, Vec3::ZERO, Quat::IDENTITY);
    for side in [-1.0_f32, 1.0_f32] {
        let lapel = build_loft_mesh(
            &[
                LoftRing::new(1.09, 0.012, 0.010)
                    .with_profile(0.012, 0.008, 0.096, 0.30)
                    .with_offset_x(side * 0.016),
                LoftRing::new(1.25, 0.024, 0.012)
                    .with_profile(0.014, 0.010, 0.104, 0.30)
                    .with_offset_x(side * 0.048),
                LoftRing::new(1.40, 0.018, 0.010)
                    .with_profile(0.012, 0.008, 0.078, 0.30)
                    .with_offset_x(side * 0.066),
            ],
            10,
            true,
            true,
        );
        b.spawn_static(lapel, suit_lapel.clone(), Vec3::ZERO, Quat::IDENTITY);
    }
    for by in [0.96_f32, 1.04_f32] {
        b.spawn_static(
            Cylinder::new(0.007, 0.006).into(),
            shoe.clone(),
            Vec3::new(0.0, by, 0.106),
            Quat::from_rotation_x(FRAC_PI_2),
        );
    }

    // Expressive sculpted human head & neck (`Head`, `y = 1.445..1.762`) with 3D nose/chin/ears and
    // `build_worker_head_image` providing soft barbershop nape hair fade + front facial features!
    {
        let head_mesh = build_loft_mesh(
            &[
                LoftRing::new(1.445, 0.055, 0.054),
                LoftRing::new(1.488, 0.051, 0.052),
                LoftRing::new(1.522, 0.058, 0.068)
                    .with_profile(0.086, 0.058, 0.012, 0.12)
                    .with_hem_sculpt(0.008, -0.014, 0.0)
                    .with_anatomy(0.0, 0.0, 0.008),
                LoftRing::new(1.568, 0.082, 0.094)
                    .with_profile(0.104, 0.088, 0.006, 0.10)
                    .with_anatomy(0.0, 0.0, 0.006),
                LoftRing::new(1.608, 0.090, 0.102)
                    .with_profile(0.108, 0.098, 0.004, 0.08)
                    .with_anatomy(0.0, 0.0, 0.016),
                LoftRing::new(1.652, 0.094, 0.106)
                    .with_profile(0.110, 0.104, 0.002, 0.08)
                    .with_anatomy(0.004, 0.0, 0.006),
                LoftRing::new(1.706, 0.086, 0.098),
                LoftRing::new(1.744, 0.056, 0.064),
                LoftRing::new(1.762, 0.018, 0.020),
            ],
            26,
            true,
            true,
        );
        let head_e = b.spawn_part(
            AvatarPartRole::Head,
            head_mesh,
            head_mat,
            Vec3::ZERO,
            Quat::IDENTITY,
        );
        for ex in [-0.093_f32, 0.093_f32] {
            let ear = build_loft_mesh(
                &[
                    LoftRing::new(1.576, 0.010, 0.013),
                    LoftRing::new(1.604, 0.015, 0.018),
                    LoftRing::new(1.630, 0.010, 0.013),
                ],
                12,
                true,
                true,
            );
            b.attach(
                head_e,
                ear,
                skin.clone(),
                Vec3::new(ex, 0.0, -0.004),
                Quat::from_rotation_y(-ex.signum() * 0.18),
            );
        }
    }

    for (upper_role, lower_role, ax, tuck_x, side_sign) in [
        (
            AvatarPartRole::LeftArm,
            AvatarPartRole::LeftForearm,
            -0.190_f32,
            0.026_f32,
            -1.0_f32,
        ),
        (
            AvatarPartRole::RightArm,
            AvatarPartRole::RightForearm,
            0.190_f32,
            -0.026_f32,
            1.0_f32,
        ),
    ] {
        let upper_sleeve = build_loft_mesh(
            &[
                LoftRing::new(-0.248, 0.048, 0.050),
                LoftRing::new(-0.160, 0.053, 0.056),
                LoftRing::new(-0.045, 0.056, 0.058).with_offset_x(tuck_x * 0.35),
                LoftRing::new(0.014, 0.044, 0.048)
                    .with_offset_x(tuck_x)
                    .with_hem_sculpt(-0.012, 0.0, 0.0),
                LoftRing::new(0.036, 0.020, 0.022).with_offset_x(tuck_x * 1.35),
            ],
            18,
            true,
            true,
        );
        let lower_sleeve = build_loft_mesh(
            &[
                LoftRing::new(-0.238, 0.043, 0.045),
                LoftRing::new(-0.110, 0.048, 0.050),
                LoftRing::new(0.006, 0.049, 0.051),
            ],
            18,
            true,
            true,
        );
        let cuff = build_loft_mesh(
            &[
                LoftRing::new(-0.264, 0.038, 0.040),
                LoftRing::new(-0.236, 0.039, 0.041),
            ],
            14,
            true,
            true,
        );
        let palm = build_loft_mesh(
            &[
                LoftRing::new(-0.324, 0.015, 0.032).with_profile(0.034, 0.030, 0.002, 0.32),
                LoftRing::new(-0.290, 0.020, 0.036).with_profile(0.038, 0.032, 0.002, 0.30),
                LoftRing::new(-0.262, 0.024, 0.030),
            ],
            14,
            true,
            true,
        );
        let thumb = build_loft_mesh(
            &[
                LoftRing::new(-0.334, 0.007, 0.009),
                LoftRing::new(-0.304, 0.011, 0.013),
                LoftRing::new(-0.274, 0.013, 0.015),
            ],
            10,
            true,
            true,
        );

        let shoulder_e = b.spawn_articulated_chain_rot(
            upper_role,
            Vec3::new(ax, 1.322, 0.0),
            Quat::from_rotation_z(side_sign * 0.052),
            Sphere::new(0.024).into(),
            suit.clone(),
            vec![(upper_sleeve, suit.clone(), Vec3::ZERO, Quat::IDENTITY)],
        );
        let elbow_e = b.spawn_part_under(
            shoulder_e,
            lower_role,
            Sphere::new(0.044).into(),
            suit.clone(),
            Vec3::new(0.0, -0.250, 0.0),
            Quat::IDENTITY,
        );
        b.attach(
            elbow_e,
            lower_sleeve,
            suit.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
        b.attach(elbow_e, cuff, shirt.clone(), Vec3::ZERO, Quat::IDENTITY);
        b.attach(
            elbow_e,
            palm,
            skin.clone(),
            Vec3::new(side_sign * 0.004, 0.0, 0.008),
            Quat::IDENTITY,
        );
        b.attach(
            elbow_e,
            thumb,
            skin.clone(),
            Vec3::new(-side_sign * 0.012, 0.0, 0.036),
            Quat::from_rotation_x(-0.16) * Quat::from_rotation_z(-side_sign * 0.14),
        );
        for (fz, flen) in [
            (0.024_f32, 0.046_f32),
            (0.008, 0.052),
            (-0.008, 0.046),
            (-0.022, 0.038),
        ] {
            let finger = build_loft_mesh(
                &[
                    LoftRing::new(-0.324 - flen, 0.0055, 0.0065).with_offset_x(-side_sign * 0.012),
                    LoftRing::new(-0.324 - flen * 0.45, 0.0075, 0.008)
                        .with_offset_x(-side_sign * 0.004),
                    LoftRing::new(-0.320, 0.0085, 0.0085),
                ],
                10,
                true,
                true,
            );
            b.attach(
                elbow_e,
                finger,
                skin.clone(),
                Vec3::new(side_sign * 0.006, 0.0, fz),
                Quat::IDENTITY,
            );
        }
    }

    for (hip_role, knee_role, lx, side_sign) in [
        (
            AvatarPartRole::LeftLeg,
            AvatarPartRole::LeftShin,
            -0.092_f32,
            -1.0_f32,
        ),
        (
            AvatarPartRole::RightLeg,
            AvatarPartRole::RightShin,
            0.092_f32,
            1.0_f32,
        ),
    ] {
        let leg_splay = 0.040_f32;
        let upper_trouser = build_loft_mesh(
            &[
                LoftRing::new(-0.372, 0.064, 0.070),
                LoftRing::new(-0.190, 0.073, 0.080),
                LoftRing::new(-0.080, 0.072, 0.078).with_offset_x(-side_sign * 0.006),
                LoftRing::new(0.0, 0.056, 0.064).with_offset_x(-side_sign * 0.014),
            ],
            18,
            true,
            false,
        );
        let lower_trouser = build_loft_mesh(
            &[
                LoftRing::new(-0.354, 0.058, 0.068).with_profile(0.072, 0.066, 0.002, 0.24),
                LoftRing::new(-0.160, 0.061, 0.067),
                LoftRing::new(0.005, 0.064, 0.070),
            ],
            18,
            true,
            true,
        );
        let oxford = build_loft_mesh(
            &[
                LoftRing::new(-0.050, 0.050, 0.118).with_profile(0.152, 0.066, 0.042, 0.46),
                LoftRing::new(-0.018, 0.048, 0.104).with_profile(0.132, 0.062, 0.034, 0.40),
                LoftRing::new(0.022, 0.042, 0.062).with_profile(0.072, 0.052, 0.008, 0.30),
            ],
            16,
            true,
            true,
        );
        let hip_e = b.spawn_articulated_chain_rot(
            hip_role,
            Vec3::new(lx, 0.790, 0.0),
            Quat::from_rotation_z(side_sign * leg_splay),
            Sphere::new(0.038).into(),
            suit.clone(),
            vec![(upper_trouser, suit.clone(), Vec3::ZERO, Quat::IDENTITY)],
        );
        let knee_e = b.spawn_part_under(
            hip_e,
            knee_role,
            Sphere::new(0.062).into(),
            suit.clone(),
            Vec3::new(0.0, -0.370, 0.0),
            Quat::IDENTITY,
        );
        b.attach(
            knee_e,
            lower_trouser,
            suit.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
        b.attach(
            knee_e,
            oxford,
            shoe.clone(),
            Vec3::new(0.0, -0.370, 0.0),
            Quat::from_rotation_z(-side_sign * leg_splay)
                * Quat::from_rotation_y(-side_sign * 0.14),
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_detailed_wheels(
    b: &mut AvatarBuilder<'_, '_, '_>,
    wheel_mat: StandardMaterial,
    rim_mat: StandardMaterial,
    cavity_mat: StandardMaterial,
    half_track: f32,
    front_z: f32,
    rear_z: f32,
    radius: f32,
) {
    let rot = Quat::from_rotation_z(FRAC_PI_2);
    for (role, x, z) in [
        (AvatarPartRole::WheelFrontLeft, -half_track, front_z),
        (AvatarPartRole::WheelFrontRight, half_track, front_z),
        (AvatarPartRole::WheelRearLeft, -half_track, rear_z),
        (AvatarPartRole::WheelRearRight, half_track, rear_z),
    ] {
        let wheel_e = b.spawn_part(
            role,
            Cylinder::new(radius, 0.23).into(),
            wheel_mat.clone(),
            Vec3::new(x, radius, z),
            rot,
        );
        // Dark inner recessed brake rotor barrel (`±0.095` inside `±0.115` tire).
        b.attach(
            wheel_e,
            Cylinder::new(radius * 0.67, 0.19).into(),
            cavity_mat.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
        // 5 machined silver spokes flush to outer rim (`±0.109`) + center hub cap.
        for spoke_i in 0..5 {
            let yaw = spoke_i as f32 * (TAU / 5.0);
            let r_mid = radius * 0.35;
            b.attach(
                wheel_e,
                Cuboid::new(radius * 0.60, 0.218, radius * 0.11).into(),
                rim_mat.clone(),
                Vec3::new(yaw.cos() * r_mid, 0.0, yaw.sin() * r_mid),
                Quat::from_rotation_y(-yaw),
            );
        }
        b.attach(
            wheel_e,
            Cylinder::new(radius * 0.20, 0.228).into(),
            rim_mat.clone(),
            Vec3::ZERO,
            Quat::IDENTITY,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::prelude::*;

    #[test]
    fn syncs_perspective_ortho_and_sub_camera_view_without_redundant_writes() {
        let mut cam = Camera::default();
        let mut proj = Projection::default();
        let params = CameraProjectionParams {
            is_ortho: true,
            fov_deg: 60.0,
            ortho_width: 28.0,
            near: 1.5,
            far: 2400.0,
            screen_offset: [0.2, -0.1],
            aspect: 16.0 / 9.0,
        };
        sync_camera_projection(&mut cam, &mut proj, &params, UVec2::new(1280, 720));
        assert!(matches!(
            proj,
            Projection::Orthographic(OrthographicProjection {
                near,
                far,
                scaling_mode: ScalingMode::FixedHorizontal { viewport_width },
                ..
            }) if (near - 1.5).abs() < 1e-4 && (far - 2400.0).abs() < 1e-3 && (viewport_width - 28.0).abs() < 1e-4
        ));
        let sub = cam.sub_camera_view.as_ref().expect("sub_camera_view");
        assert_eq!(sub.full_size, UVec2::new(1280, 720));
        assert!((sub.offset.x - 256.0).abs() < 1e-2);
        assert!((sub.offset.y - (-72.0)).abs() < 1e-2);

        let persp_params = CameraProjectionParams {
            is_ortho: false,
            fov_deg: 55.0,
            near: 0.5,
            far: 8000.0,
            screen_offset: [0.0, 0.0],
            ..CameraProjectionParams::default()
        };
        sync_camera_projection(&mut cam, &mut proj, &persp_params, UVec2::new(1280, 720));
        assert!(matches!(
            proj,
            Projection::Perspective(PerspectiveProjection { far, .. }) if (far - 8000.0).abs() < 1e-3
        ));
        assert!(cam.sub_camera_view.is_none());
    }

    #[test]
    fn spawns_all_five_third_person_avatar_rigs_and_valid_balloon_gore_mesh() {
        let balloon = build_balloon_envelope_mesh(20, 28);
        assert!(balloon.count_vertices() > 400);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();

        let kinds = [
            ThirdPersonAvatarKind::Robot,
            ThirdPersonAvatarKind::Ambulance,
            ThirdPersonAvatarKind::BlackCar,
            ThirdPersonAvatarKind::HotAirBalloon,
            ThirdPersonAvatarKind::Worker,
        ];

        fn sync_slot(app: &mut App, slot: usize, av: AvatarRigState) {
            let mut state = bevy::ecs::system::SystemState::<(
                Commands,
                ResMut<Assets<Mesh>>,
                ResMut<Assets<StandardMaterial>>,
                ResMut<Assets<Image>>,
                Query<
                    (
                        Entity,
                        &TwinThirdPersonAvatar,
                        &mut Transform,
                        &mut Visibility,
                    ),
                    Without<TwinAvatarPart>,
                >,
                Query<(&TwinAvatarPart, &mut Transform), Without<TwinThirdPersonAvatar>>,
            )>::new(app.world_mut());
            {
                let (mut commands, mut meshes, mut materials, mut images, mut roots, mut parts) =
                    state
                        .get_mut(app.world_mut())
                        .expect("valid avatar test queries");
                sync_third_person_avatar(
                    slot,
                    Some(av),
                    &RenderLayers::layer(slot),
                    &mut commands,
                    &mut meshes,
                    &mut materials,
                    &mut images,
                    &mut roots,
                    &mut parts,
                );
            }
            state.apply(app.world_mut());
        }

        for (slot, kind) in kinds.into_iter().enumerate() {
            sync_slot(
                &mut app,
                slot,
                AvatarRigState {
                    kind,
                    position: [0.0, 0.0, 0.0],
                    yaw_rad: 0.0,
                    speed_mps: 2.0,
                    phase_rad: 0.5,
                    bob_y: 0.0,
                    grounded: true,
                    ..AvatarRigState::default()
                },
            );
        }

        // Exercise the post-spawn update branch on BlackCar so tilted windshields retain rest_rotation.
        sync_slot(
            &mut app,
            2,
            AvatarRigState {
                kind: ThirdPersonAvatarKind::BlackCar,
                position: [1.0, 0.0, 2.0],
                yaw_rad: 0.25,
                speed_mps: 3.0,
                phase_rad: 1.1,
                bob_y: 0.0,
                grounded: true,
                ..AvatarRigState::default()
            },
        );

        let count_roots = app
            .world_mut()
            .query::<&TwinThirdPersonAvatar>()
            .iter(app.world())
            .count();
        let count_parts = app
            .world_mut()
            .query::<&TwinAvatarPart>()
            .iter(app.world())
            .count();
        let tilted_blackcar_body_parts = app
            .world_mut()
            .query::<(&TwinAvatarPart, &Transform)>()
            .iter(app.world())
            .filter(|(part, tf)| {
                part.slot == 2
                    && part.role == AvatarPartRole::Body
                    && tf.rotation.dot(Quat::IDENTITY).abs() < 0.99
            })
            .count();
        let count_images = app.world().resource::<Assets<Image>>().len();
        assert_eq!(count_roots, 5);
        assert!(
            count_parts >= 20,
            "expected multi-part rig entities across all 5 avatars, got {count_parts}"
        );
        assert!(
            tilted_blackcar_body_parts >= 2,
            "expected BlackCar front/rear windshields to preserve rest_rotation, got {tilted_blackcar_body_parts}"
        );
        assert!(
            count_images >= 6,
            "expected procedural livery/emblem/balloon/wicker textures for avatars, got {count_images}"
        );
    }

    #[test]
    fn sanitizes_non_finite_projection_and_avatar_rig_parameters() {
        for is_ortho in [false, true] {
            let mut cam = Camera::default();
            let mut proj = Projection::default();
            let params = CameraProjectionParams {
                is_ortho,
                fov_deg: f32::NAN,
                ortho_width: f32::INFINITY,
                near: f32::NAN,
                far: f32::NEG_INFINITY,
                screen_offset: [f32::NAN, f32::INFINITY],
                aspect: f32::NAN,
            };
            sync_camera_projection(&mut cam, &mut proj, &params, UVec2::ZERO);
            match &proj {
                Projection::Perspective(p) => {
                    assert!(p.fov.is_finite() && p.fov > 0.0);
                    assert!(p.near.is_finite() && p.near > 0.0);
                    assert!(p.far.is_finite() && p.far > p.near);
                    assert!(p.aspect_ratio.is_finite() && p.aspect_ratio > 0.0);
                }
                Projection::Orthographic(o) => {
                    assert!(o.near.is_finite() && o.near > 0.0);
                    assert!(o.far.is_finite() && o.far > o.near);
                    assert!(matches!(
                        o.scaling_mode,
                        ScalingMode::FixedHorizontal { viewport_width }
                            if viewport_width.is_finite() && viewport_width > 0.0
                    ));
                }
                Projection::Custom(_) => panic!("unexpected custom projection"),
            }
            assert!(cam.sub_camera_view.is_none());
        }

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();

        let sync_non_finite = |app: &mut App, av: AvatarRigState| {
            let mut state = bevy::ecs::system::SystemState::<(
                Commands,
                ResMut<Assets<Mesh>>,
                ResMut<Assets<StandardMaterial>>,
                ResMut<Assets<Image>>,
                Query<
                    (
                        Entity,
                        &TwinThirdPersonAvatar,
                        &mut Transform,
                        &mut Visibility,
                    ),
                    Without<TwinAvatarPart>,
                >,
                Query<(&TwinAvatarPart, &mut Transform), Without<TwinThirdPersonAvatar>>,
            )>::new(app.world_mut());
            {
                let (mut commands, mut meshes, mut materials, mut images, mut roots, mut parts) =
                    state
                        .get_mut(app.world_mut())
                        .expect("valid avatar test queries");
                sync_third_person_avatar(
                    0,
                    Some(av),
                    &RenderLayers::layer(0),
                    &mut commands,
                    &mut meshes,
                    &mut materials,
                    &mut images,
                    &mut roots,
                    &mut parts,
                );
            }
            state.apply(app.world_mut());
        };

        let bad_avatar = AvatarRigState {
            kind: ThirdPersonAvatarKind::Robot,
            position: [f32::NAN, f32::INFINITY, f32::NEG_INFINITY],
            yaw_rad: f32::NAN,
            speed_mps: f32::INFINITY,
            phase_rad: f32::NAN,
            bob_y: f32::INFINITY,
            grounded: true,
            steer_rad: f32::NAN,
            pitch_rad: f32::INFINITY,
            roll_rad: f32::NEG_INFINITY,
        };
        // First call spawns via spawn_avatar_rig; second call updates existing root & parts.
        sync_non_finite(&mut app, bad_avatar);
        sync_non_finite(&mut app, bad_avatar);

        for (_, tf) in app
            .world_mut()
            .query::<(&TwinThirdPersonAvatar, &Transform)>()
            .iter(app.world())
        {
            assert!(
                tf.translation.is_finite(),
                "non-finite root translation: {tf:?}"
            );
            assert!(tf.rotation.is_finite(), "non-finite root rotation: {tf:?}");
            assert!(tf.scale.is_finite(), "non-finite root scale: {tf:?}");
        }
        for (_, tf) in app
            .world_mut()
            .query::<(&TwinAvatarPart, &Transform)>()
            .iter(app.world())
        {
            assert!(
                tf.translation.is_finite(),
                "non-finite part translation: {tf:?}"
            );
            assert!(tf.rotation.is_finite(), "non-finite part rotation: {tf:?}");
            assert!(tf.scale.is_finite(), "non-finite part scale: {tf:?}");
        }
    }

    #[test]
    fn sync_camera_projection_keeps_far_strictly_greater_than_near_for_extreme_near() {
        for (bad_near, bad_far) in [(1e38_f32, 1e38_f32), (1e38_f32, f32::NAN)] {
            let mut cam = Camera::default();
            let mut proj = Projection::default();
            let params = CameraProjectionParams {
                near: bad_near,
                far: bad_far,
                ..CameraProjectionParams::default()
            };
            sync_camera_projection(&mut cam, &mut proj, &params, UVec2::new(1280, 720));
            match proj {
                Projection::Perspective(p) => {
                    assert!(p.near.is_finite() && p.near > 0.0);
                    assert!(p.far.is_finite() && p.far > p.near);
                }
                _ => panic!("expected perspective projection"),
            }
        }
    }

    #[test]
    fn multi_avatar_persistence_cinema_camera_gizmos_forward_wheel_spin_and_knee_flexion() {
        use digitaltwin_scene::{CameraPose, TwinCameraDef, TwinSceneNode};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();

        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.main_camera_id = Some("cam-main".into());
        doc.cameras = vec![
            TwinCameraDef {
                id: "cam-main".into(),
                kind: TwinCameraKind::ArcRotate,
                ..TwinCameraDef::default()
            },
            TwinCameraDef {
                id: "cam-follow".into(),
                kind: TwinCameraKind::Follow,
                follow_distance: 10.0,
                follow_height_offset: 8.0,
                ..TwinCameraDef::default()
            },
            TwinCameraDef {
                id: "cam-walk".into(),
                kind: TwinCameraKind::Walk,
                pose: CameraPose {
                    position: [6.0, 2.2, 8.0],
                    target: [0.0, 2.2, 0.0],
                },
                ..TwinCameraDef::default()
            },
            TwinCameraDef {
                id: "cam-fps".into(),
                kind: TwinCameraKind::Fps,
                pose: CameraPose {
                    position: [-5.0, 1.7, 6.0],
                    target: [0.0, 1.7, 0.0],
                },
                ..TwinCameraDef::default()
            },
            TwinCameraDef {
                id: "cam-robot".into(),
                kind: TwinCameraKind::ThirdPerson,
                preset_avatar: Some("robot".into()),
                ..TwinCameraDef::default()
            },
            TwinCameraDef {
                id: "cam-amb".into(),
                kind: TwinCameraKind::ThirdPerson,
                preset_avatar: Some("ambulance".into()),
                ..TwinCameraDef::default()
            },
        ];
        doc.nodes.push(TwinSceneNode {
            id: "__cam_meta_cam-amb".into(),
            kind: digitaltwin_scene::TwinNodeKind::TransformGroup,
            visible: false,
            extra_props: std::collections::BTreeMap::from([(
                "modelPosition".to_owned(),
                TwinPropValue::Vec3([12.0, 0.0, -6.0]),
            )]),
            ..TwinSceneNode::default()
        });
        let board = BoardLayerStack {
            twin_scene_doc: Some(doc),
            ..BoardLayerStack::default()
        };

        let run_scene_sync =
            |app: &mut App, is_editor: bool, active_id: &str, av: Option<AvatarRigState>| {
                let mut state = bevy::ecs::system::SystemState::<(
                    Commands,
                    ResMut<Assets<Mesh>>,
                    ResMut<Assets<StandardMaterial>>,
                    ResMut<Assets<Image>>,
                    Query<
                        (
                            Entity,
                            &TwinThirdPersonAvatar,
                            &mut Transform,
                            &mut Visibility,
                        ),
                        (Without<TwinAvatarPart>, Without<TwinEditorCameraGizmo>),
                    >,
                    Query<
                        (&TwinAvatarPart, &mut Transform),
                        (
                            Without<TwinThirdPersonAvatar>,
                            Without<TwinEditorCameraGizmo>,
                        ),
                    >,
                    Query<
                        (
                            Entity,
                            &TwinEditorCameraGizmo,
                            &mut Transform,
                            &mut Visibility,
                        ),
                        (Without<TwinThirdPersonAvatar>, Without<TwinAvatarPart>),
                    >,
                )>::new(app.world_mut());
                {
                    let (
                        mut commands,
                        mut meshes,
                        mut materials,
                        mut images,
                        mut roots,
                        mut parts,
                        mut gizmos,
                    ) = state.get_mut(app.world_mut()).expect("queries");
                    sync_scene_cameras_and_avatars(
                        0,
                        true,
                        is_editor,
                        &board,
                        Some(active_id),
                        av,
                        Vec3::new(15.0, 12.0, 18.0),
                        1.0,
                        &RenderLayers::layer(0),
                        &mut commands,
                        &mut meshes,
                        &mut materials,
                        &mut images,
                        &mut roots,
                        &mut parts,
                        &mut gizmos,
                    );
                }
                state.apply(app.world_mut());
            };

        // 1. Viewing from `cam-main` in Editor mode: BOTH third-person avatars remain visible AND
        // 3 white cinema camera gizmos spawn for `cam-follow`, `cam-walk`, and `cam-fps`!
        run_scene_sync(&mut app, true, "cam-main", None);
        assert_eq!(
            app.world_mut()
                .query::<&TwinThirdPersonAvatar>()
                .iter(app.world())
                .count(),
            2,
            "both stationary third-person avatars must remain visible when viewing from 鸟瞰相机"
        );
        assert_eq!(
            app.world_mut()
                .query::<(&TwinEditorCameraGizmo, &Visibility)>()
                .iter(app.world())
                .filter(|(_, v)| **v == Visibility::Inherited)
                .count(),
            3,
            "expected 3 visible 3D white cinema camera gizmos in Editor mode"
        );

        // 2. Switching to Preview/Publish (`is_editor = false`) hides cinema camera gizmos while keeping avatars!
        run_scene_sync(&mut app, false, "cam-main", None);
        assert_eq!(
            app.world_mut()
                .query::<(&TwinEditorCameraGizmo, &Visibility)>()
                .iter(app.world())
                .filter(|(_, v)| **v == Visibility::Inherited)
                .count(),
            0,
            "cinema camera gizmos must hide in Preview/Publish runtime"
        );

        // 3. Verify forward wheel spin & steering on `cam-amb`, and knee flexion on `cam-robot`.
        let amb_drive = AvatarRigState {
            kind: ThirdPersonAvatarKind::Ambulance,
            position: [12.0, 0.0, -6.0],
            yaw_rad: 0.0,
            speed_mps: 8.0,
            phase_rad: 0.35,
            bob_y: 0.0,
            grounded: true,
            steer_rad: 0.25,
            pitch_rad: 0.0,
            roll_rad: 0.0,
        };
        run_scene_sync(&mut app, false, "cam-amb", Some(amb_drive));
        for (part, tf) in app
            .world_mut()
            .query::<(&TwinAvatarPart, &Transform)>()
            .iter(app.world())
        {
            if part.camera_id == "cam-amb" && part.role == AvatarPartRole::WheelRearLeft {
                // Top of tire in cylinder-local space is `(+r, 0, 0)`: when rolling forward (+Z), rotated `z` MUST be > 0!
                let rotated_top = tf.rotation * Vec3::new(0.38, 0.0, 0.0);
                assert!(
                    rotated_top.z > 0.05,
                    "vehicle wheel spun backwards instead of rolling forward (+Z): {rotated_top:?}"
                );
            }
        }

        let robot_walk = AvatarRigState {
            kind: ThirdPersonAvatarKind::Robot,
            position: [0.0, 0.0, 0.0],
            yaw_rad: 0.0,
            speed_mps: 2.3,
            phase_rad: 0.2,
            bob_y: 0.0,
            grounded: true,
            ..AvatarRigState::default()
        };
        run_scene_sync(&mut app, false, "cam-robot", Some(robot_walk));
        let mut saw_flexed_shin = false;
        for (part, tf) in app
            .world_mut()
            .query::<(&TwinAvatarPart, &Transform)>()
            .iter(app.world())
        {
            if part.camera_id == "cam-robot"
                && matches!(
                    part.role,
                    AvatarPartRole::LeftShin | AvatarPartRole::RightShin
                )
            {
                // Knee flexing backward moves shin tip `(0, -0.35, 0)` to negative `z < -0.02` (never hyperextending +Z!).
                let shin_tip = tf.rotation * Vec3::new(0.0, -0.35, 0.0);
                assert!(
                    shin_tip.z <= 1e-4,
                    "humanoid knee hyperextended forward: {shin_tip:?}"
                );
                if shin_tip.z < -0.03 {
                    saw_flexed_shin = true;
                }
            }
        }
        assert!(
            saw_flexed_shin,
            "expected articulated knee flexion during robot walk"
        );

        // 4. Reversing vehicle (`speed_mps < 0`, `phase_rad < 0`) preserves signed speed and rolls wheels backward (-Z).
        let amb_reverse = AvatarRigState {
            kind: ThirdPersonAvatarKind::Ambulance,
            position: [12.0, 0.0, -8.5],
            yaw_rad: 0.0,
            speed_mps: -5.2,
            phase_rad: -0.35,
            bob_y: 0.0,
            grounded: true,
            steer_rad: -0.18,
            pitch_rad: -0.02,
            roll_rad: 0.0,
        };
        run_scene_sync(&mut app, false, "cam-amb", Some(amb_reverse));
        for (part, tf) in app
            .world_mut()
            .query::<(&TwinAvatarPart, &Transform)>()
            .iter(app.world())
        {
            if part.camera_id == "cam-amb" && part.role == AvatarPartRole::WheelRearLeft {
                let rotated_top = tf.rotation * Vec3::new(0.38, 0.0, 0.0);
                assert!(
                    rotated_top.z < -0.05,
                    "reversing vehicle wheel must roll backward (-Z): {rotated_top:?}"
                );
            }
        }
    }
}
