//! Physics joint & motion constraints for scene node pairs (`铰链约束`, `球和套接约束`,
//! `距离约束`, `棱柱约束`, `滑动约束`).

use bevy::prelude::*;
use digitaltwin_scene::TwinSceneNode;

use crate::{
    models::ModelPhysicsBody,
    registry::NodeVisualRegistry,
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

use super::{prop_bool, prop_f32, prop_str, prop_vec3};

/// Supported 3D physics constraint joint types matching ShanHaiBi `v4.7.14`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConstraintKind {
    /// Single-axis revolute hinge joint (`铰链约束`) with `[min, max]` angle clamp.
    Hinge,
    /// Spherical ball-and-socket pivot joint (`球和套接约束`).
    BallAndSocket,
    /// Fixed-length spatial separation constraint (`距离约束`).
    Distance,
    /// Translating prismatic slide rail with locked rotation (`棱柱约束`).
    Prismatic,
    /// Cylindrical slide rail permitting axial twist along slide axis (`滑动约束`).
    Slider,
}

impl ConstraintKind {
    /// Parses `constraintType` prop or preset string into a [`ConstraintKind`].
    #[must_use]
    pub fn from_prop_str(raw: &str) -> Self {
        let norm = raw.trim().to_ascii_lowercase();
        if norm.contains("ball") || norm.contains("球和套接") {
            Self::BallAndSocket
        } else if norm.contains("distance") || norm.contains("距离") {
            Self::Distance
        } else if norm.contains("prismatic") || norm.contains("棱柱") {
            Self::Prismatic
        } else if norm.contains("slider") || norm.contains("滑动") {
            Self::Slider
        } else {
            Self::Hinge
        }
    }
}

/// Active ECS joint constraint linking `body_a_node_id` (parent physics body) to `target_node_id`.
#[derive(Component, Debug, Clone)]
pub struct PhysicsConstraintRunner {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Constraint node ID.
    pub node_id: String,
    /// Constraint kind.
    pub kind: ConstraintKind,
    /// Parent/Body A node ID (resolved from `bodyANodeId` or `node.parent_id`).
    pub body_a_node_id: String,
    /// Target/Body B node ID (`targetNodeId` / `"target-id"`).
    pub target_node_id: String,
    /// Local anchor translation relative to `body_a` in meters.
    pub local_anchor: Vec3,
    /// Local joint frame Euler angles (`[x, y, z]` degrees).
    pub local_rotation_deg: Vec3,
    /// Local joint scale metadata.
    pub local_scale: Vec3,
    /// Minimum hinge rotation limit in degrees.
    pub min_angle_deg: f32,
    /// Maximum hinge rotation limit in degrees.
    pub max_angle_deg: f32,
    /// Target distance in meters for [`ConstraintKind::Distance`].
    pub distance: f32,
    /// Optional axial travel bounds `[min_m, max_m]` for [`ConstraintKind::Prismatic`] and [`ConstraintKind::Slider`].
    pub slide_limits: Option<[f32; 2]>,
    /// Whether this constraint is active.
    pub enabled: bool,
}

/// Returns `true` when `node` represents a `kitPieceType == "physics-constraint"` joint node.
#[must_use]
pub fn is_constraint_node(node: &TwinSceneNode) -> bool {
    node.kind == digitaltwin_scene::TwinNodeKind::TransformGroup
        && prop_str(node, &["kitPieceType", "pieceType"])
            .is_some_and(|t| t.eq_ignore_ascii_case("physics-constraint"))
}

/// Spawns a [`PhysicsConstraintRunner`] entity for a `physics-constraint` child node.
pub fn spawn_constraint_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let co = ctx.node.constraint.as_ref();
    let type_str = co
        .map(|c| c.constraint_type.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(ctx.node, &["constraintType", "constraint-type", "type"]))
        .unwrap_or("hinge");
    let kind = ConstraintKind::from_prop_str(type_str);
    let body_a = if let Some(c) = co {
        c.body_a_node_id.clone()
    } else if let Some(raw) = prop_str(ctx.node, &["bodyANodeId", "body-a-id"]) {
        raw.to_owned()
    } else {
        ctx.node.parent_id.clone().unwrap_or_default()
    };
    let target_b = co
        .map(|c| c.body_b_node_id.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            prop_str(
                ctx.node,
                &[
                    "targetNodeId",
                    "target-id",
                    "targetId",
                    "bodyBNodeId",
                    "body-b-id",
                ],
            )
        })
        .or_else(|| {
            ctx.node
                .parent_id
                .as_deref()
                .filter(|p| *p != body_a.as_str())
        })
        .unwrap_or("")
        .to_owned();
    let local_anchor = prop_vec3(
        ctx.node,
        &["anchor", "jointPosition"],
        Vec3::from_array(ctx.node.position),
    );
    let local_rot = prop_vec3(
        ctx.node,
        &["jointRotation"],
        Vec3::from_array(ctx.node.rotation_deg),
    );
    let local_scale = Vec3::from_array(ctx.node.scale);
    let min_angle = co.map_or_else(
        || prop_f32(ctx.node, &["minAngle", "min-angle"], 0.0),
        |c| c.min_angle_deg,
    );
    let max_angle = co.map_or_else(
        || prop_f32(ctx.node, &["maxAngle", "max-angle"], 0.0),
        |c| c.max_angle_deg,
    );
    let distance = co.map_or_else(|| prop_f32(ctx.node, &["distance"], 0.0), |c| c.distance);
    let has_slide_limit = ctx.node.extra_props.contains_key("minDistance")
        || ctx.node.extra_props.contains_key("min-distance")
        || ctx.node.extra_props.contains_key("maxDistance")
        || ctx.node.extra_props.contains_key("max-distance");
    let slide_limits = has_slide_limit.then(|| {
        let raw_min = prop_f32(ctx.node, &["minDistance", "min-distance"], -1000.0);
        let raw_max = prop_f32(ctx.node, &["maxDistance", "max-distance"], 1000.0);
        let lo = if raw_min.is_finite() {
            raw_min
        } else {
            -1000.0
        };
        let hi = if raw_max.is_finite() { raw_max } else { 1000.0 };
        [lo.min(hi), lo.max(hi)]
    });
    let enabled = ctx.node.visible
        && co.map_or_else(
            || prop_bool(ctx.node, &["enable", "enabled"], true),
            |c| c.enabled,
        );

    let mut ecmd = ctx.commands.spawn((
        ctx.local_transform,
        if ctx.node.visible {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        },
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        PhysicsConstraintRunner {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            kind,
            body_a_node_id: body_a,
            target_node_id: target_b,
            local_anchor: if local_anchor.is_finite() {
                local_anchor
            } else {
                Vec3::ZERO
            },
            local_rotation_deg: if local_rot.is_finite() {
                local_rot
            } else {
                Vec3::ZERO
            },
            local_scale: if local_scale.is_finite() {
                local_scale
            } else {
                Vec3::ONE
            },
            min_angle_deg: if min_angle.is_finite() {
                min_angle
            } else {
                0.0
            },
            max_angle_deg: if max_angle.is_finite() {
                max_angle
            } else {
                0.0
            },
            distance: if distance.is_finite() {
                distance.max(0.0)
            } else {
                0.0
            },
            slide_limits,
            enabled,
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

/// Solves joint constraint kinematics and rigid-body velocity projection between parent Body A
/// and target Body B in `PostUpdate`.
pub fn step_physics_constraints(
    registry: Res<NodeVisualRegistry>,
    constraints_q: Query<&PhysicsConstraintRunner>,
    mut bodies_q: Query<(&mut Transform, Option<&mut ModelPhysicsBody>)>,
) {
    for runner in &constraints_q {
        if !runner.enabled
            || runner.body_a_node_id.is_empty()
            || runner.target_node_id.is_empty()
            || runner.target_node_id == runner.body_a_node_id
        {
            continue;
        }
        let Some(ent_a) = registry
            .get(runner.slot, &runner.body_a_node_id)
            .and_then(|entry| entry.root_entity)
        else {
            continue;
        };
        let Some(ent_b) = registry
            .get(runner.slot, &runner.target_node_id)
            .and_then(|entry| entry.root_entity)
        else {
            continue;
        };
        if ent_a == ent_b {
            continue;
        }
        let Ok([(tf_a, phys_a), (mut tf_b, mut phys_b)]) = bodies_q.get_many_mut([ent_a, ent_b])
        else {
            continue;
        };

        let anchor_pos_a = phys_a
            .as_deref()
            .filter(|a| a.disable_sync)
            .map_or(tf_a.translation, |a| a.sim_position);
        let body_a_vel = phys_a.as_deref().map_or(Vec3::ZERO, |a| a.linear_velocity);
        let cur_pos_b = phys_b
            .as_deref()
            .map_or(tf_b.translation, |b| b.sim_position);

        let anchor = anchor_pos_a + tf_a.rotation * runner.local_anchor;
        let frame_rot = tf_a.rotation
            * Quat::from_euler(
                EulerRot::YXZ,
                runner.local_rotation_deg.y.to_radians(),
                runner.local_rotation_deg.x.to_radians(),
                runner.local_rotation_deg.z.to_radians(),
            );

        let next_pos;
        let mut next_rot = tf_b.rotation;

        match runner.kind {
            ConstraintKind::BallAndSocket => {
                next_pos = anchor;
                if let Some(body_b) = phys_b.as_deref_mut() {
                    body_b.linear_velocity = body_a_vel;
                }
            }
            ConstraintKind::Distance => {
                let d = runner.distance.max(0.0);
                let delta = cur_pos_b - anchor;
                let dir = delta.try_normalize().unwrap_or(frame_rot * Vec3::X);
                next_pos = anchor + dir * d;
                if let Some(body_b) = phys_b.as_deref_mut() {
                    let rel_v = body_b.linear_velocity - body_a_vel;
                    let radial_v = rel_v.dot(dir);
                    body_b.linear_velocity = body_a_vel + (rel_v - dir * radial_v);
                }
            }
            ConstraintKind::Hinge => {
                next_pos = anchor;
                let rel_rot = frame_rot.inverse() * tf_b.rotation;
                let (yaw, _pitch, _roll) = rel_rot.to_euler(EulerRot::YXZ);
                let lo = runner.min_angle_deg.min(runner.max_angle_deg).to_radians();
                let hi = runner.min_angle_deg.max(runner.max_angle_deg).to_radians();
                next_rot = frame_rot * Quat::from_rotation_y(yaw.clamp(lo, hi));
                if let Some(body_b) = phys_b.as_deref_mut() {
                    body_b.linear_velocity = body_a_vel;
                }
            }
            ConstraintKind::Prismatic | ConstraintKind::Slider => {
                let axis = (frame_rot * Vec3::X).normalize_or(Vec3::X);
                let raw_proj = (cur_pos_b - anchor).dot(axis);
                let (clamped_proj, hit_min, hit_max) = match runner.slide_limits {
                    Some([lo, hi]) => (raw_proj.clamp(lo, hi), raw_proj < lo, raw_proj > hi),
                    None => (raw_proj, false, false),
                };
                next_pos = anchor + axis * clamped_proj;
                if runner.kind == ConstraintKind::Prismatic {
                    next_rot = frame_rot;
                } else {
                    let rel_rot = frame_rot.inverse() * tf_b.rotation;
                    let (roll_x, _, _) = rel_rot.to_euler(EulerRot::XYZ);
                    next_rot = frame_rot * Quat::from_rotation_x(roll_x);
                }
                if let Some(body_b) = phys_b.as_deref_mut() {
                    let mut axial_v = (body_b.linear_velocity - body_a_vel).dot(axis);
                    if (hit_min && axial_v < 0.0) || (hit_max && axial_v > 0.0) {
                        axial_v = if axial_v.abs() > 0.35 {
                            -axial_v * body_b.restitution
                        } else {
                            0.0
                        };
                    }
                    body_b.linear_velocity = body_a_vel + axis * axial_v;
                }
            }
        }

        let sync_visual = match phys_b.as_deref_mut() {
            Some(body_b) => {
                body_b.sim_position = next_pos;
                if body_b.linear_velocity.length_squared() > 1e-6 {
                    body_b.sleeping = false;
                }
                !body_b.disable_sync
            }
            None => true,
        };
        if sync_visual {
            if next_pos.is_finite() {
                tf_b.translation = next_pos;
            }
            if next_rot.is_finite() {
                tf_b.rotation = next_rot;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::SlotSurfaceModifiers;
    use digitaltwin_scene::{TwinNodeKind, TwinPropValue, TwinSceneDocument};
    use bevy::platform::collections::HashMap;

    fn make_constraint_node(id: &str, ctype: &str, body_a: &str, target_b: &str) -> TwinSceneNode {
        let mut node = TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            parent_id: Some(body_a.to_owned()),
            kind: TwinNodeKind::TransformGroup,
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("physics-constraint".into()),
        );
        node.extra_props
            .insert("constraintType".into(), TwinPropValue::Str(ctype.into()));
        node.extra_props
            .insert("bodyANodeId".into(), TwinPropValue::Str(body_a.into()));
        node.extra_props
            .insert("targetNodeId".into(), TwinPropValue::Str(target_b.into()));
        node
    }

    #[test]
    fn resolves_and_steps_all_five_constraint_kinds_without_aliasing_panic() {
        let kinds = [
            ("hinge", ConstraintKind::Hinge),
            ("ballAndSocket", ConstraintKind::BallAndSocket),
            ("distance", ConstraintKind::Distance),
            ("prismatic", ConstraintKind::Prismatic),
            ("slider", ConstraintKind::Slider),
        ];
        for (ctype, expected) in kinds {
            assert_eq!(ConstraintKind::from_prop_str(ctype), expected);

            let mut app = App::new();
            app.add_plugins(MinimalPlugins);
            app.init_resource::<NodeVisualRegistry>();
            app.add_systems(PostUpdate, step_physics_constraints);

            let ent_a = app
                .world_mut()
                .spawn(Transform::from_xyz(1.0, 2.0, 3.0))
                .id();
            let ent_b = app
                .world_mut()
                .spawn(
                    Transform::from_xyz(10.0, 8.0, 9.0).with_rotation(Quat::from_rotation_y(1.8)),
                )
                .id();
            app.world_mut()
                .resource_scope(|_, mut reg: Mut<NodeVisualRegistry>| {
                    reg.register_root(0, "body-a", ent_a);
                    reg.register_root(0, "body-b", ent_b);
                });

            let mut cnode = make_constraint_node(&format!("c-{ctype}"), ctype, "body-a", "body-b");
            cnode
                .extra_props
                .insert("distance".into(), TwinPropValue::Float(4.0));
            cnode
                .extra_props
                .insert("minAngle".into(), TwinPropValue::Float(-30.0));
            cnode
                .extra_props
                .insert("maxAngle".into(), TwinPropValue::Float(30.0));
            assert!(is_constraint_node(&cnode));

            let self_node = make_constraint_node("c-self", ctype, "body-a", "body-a");
            let doc = TwinSceneDocument {
                nodes: vec![cnode.clone(), self_node.clone()],
                ..TwinSceneDocument::default()
            };
            let mat_map = HashMap::new();
            app.world_mut().init_resource::<Assets<Mesh>>();
            app.world_mut().init_resource::<Assets<StandardMaterial>>();
            app.world_mut()
                .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                    world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                        world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                            let mut cmds = world.commands();
                            for node in [&cnode, &self_node] {
                                let mut ctx = NodeSpawnContext {
                                    slot: 0,
                                    render_layer: bevy::camera::visibility::RenderLayers::layer(0),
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
                                    spawn_constraint_node(&mut ctx),
                                    NodeSpawnOutcome::Handled
                                );
                            }
                        });
                    });
                });
            app.world_mut().flush();
            app.update();

            let tf_b = *app.world().entity(ent_b).get::<Transform>().unwrap();
            match expected {
                ConstraintKind::BallAndSocket => {
                    assert!(tf_b.translation.distance(Vec3::new(1.0, 2.0, 3.0)) < 1e-4);
                }
                ConstraintKind::Distance => {
                    assert!(
                        (tf_b.translation.distance(Vec3::new(1.0, 2.0, 3.0)) - 4.0).abs() < 1e-4
                    );
                }
                ConstraintKind::Hinge => {
                    assert!(tf_b.translation.distance(Vec3::new(1.0, 2.0, 3.0)) < 1e-4);
                    let (yaw, _, _) = tf_b.rotation.to_euler(EulerRot::YXZ);
                    assert!(yaw <= 30.0_f32.to_radians() + 1e-4);
                }
                ConstraintKind::Prismatic => {
                    assert!((tf_b.translation.y - 2.0).abs() < 1e-4);
                    assert!((tf_b.translation.z - 3.0).abs() < 1e-4);
                    assert!(tf_b.rotation.angle_between(Quat::IDENTITY) < 1e-4);
                }
                ConstraintKind::Slider => {
                    assert!((tf_b.translation.y - 2.0).abs() < 1e-4);
                    assert!((tf_b.translation.z - 3.0).abs() < 1e-4);
                }
            }
        }
    }

    #[test]
    fn twin_constraint_config_unbound_body_a_skips_solving_and_uses_zero_defaults() {
        use digitaltwin_scene::TwinConstraintConfig;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(PostUpdate, step_physics_constraints);

        let ent_parent = app
            .world_mut()
            .spawn(Transform::from_xyz(5.0, 6.0, 7.0))
            .id();
        let ent_other = app
            .world_mut()
            .spawn(Transform::from_xyz(1.0, 2.0, 3.0))
            .id();
        app.world_mut()
            .resource_scope(|_, mut reg: Mut<NodeVisualRegistry>| {
                reg.register_root(0, "parent-mesh", ent_parent);
                reg.register_root(0, "other-body", ent_other);
            });

        let mut unbound_node = TwinSceneNode {
            id: "c-unbound".to_owned(),
            name: "铰链约束".to_owned(),
            parent_id: Some("parent-mesh".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            constraint: Some(TwinConstraintConfig {
                constraint_type: "hinge".to_owned(),
                body_a_node_id: String::new(),
                body_b_node_id: "parent-mesh".to_owned(),
                min_angle_deg: 0.0,
                max_angle_deg: 0.0,
                distance: 0.0,
                enabled: true,
            }),
            ..TwinSceneNode::default()
        };
        unbound_node.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("physics-constraint".into()),
        );
        let doc = TwinSceneDocument {
            nodes: vec![unbound_node.clone()],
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
                            render_layer: bevy::camera::visibility::RenderLayers::layer(0),
                            node: &unbound_node,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: Some(ent_parent),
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
                        assert_eq!(spawn_constraint_node(&mut ctx), NodeSpawnOutcome::Handled);
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        let mut runners = app.world_mut().query::<&PhysicsConstraintRunner>();
        let runner = runners.single(app.world()).unwrap();
        assert!(runner.body_a_node_id.is_empty());
        assert_eq!(runner.target_node_id, "parent-mesh");
        assert!((runner.distance - 0.0).abs() < 1e-6);
        assert!((runner.min_angle_deg - 0.0).abs() < 1e-6);
        assert!((runner.max_angle_deg - 0.0).abs() < 1e-6);

        let tf_parent = *app.world().entity(ent_parent).get::<Transform>().unwrap();
        assert!(tf_parent.translation.distance(Vec3::new(5.0, 6.0, 7.0)) < 1e-4);
    }

    #[test]
    fn dynamic_rigid_bodies_coupled_with_distance_pendulum_and_prismatic_slide_limits() {
        use crate::models::{parse_model_physics_body, step_model_rigid_bodies};
        use digitaltwin_scene::TwinPhysicsConfig;

        let mut app = App::new();
        app.init_resource::<NodeVisualRegistry>();
        app.add_systems(
            PostUpdate,
            (step_model_rigid_bodies, step_physics_constraints).chain(),
        );

        // 1. Distance pendulum: anchor at (0, 6, 0), dynamic bob starts horizontally at (3, 6, 0) with distance = 3.0.
        let anchor_ent = app
            .world_mut()
            .spawn(Transform::from_xyz(0.0, 6.0, 0.0))
            .id();
        let bob_node = TwinSceneNode {
            id: "pendulum-bob".to_owned(),
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: true,
                disable_sync: false,
                mass: 2.0,
                shape: "sphere".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        let bob_phys =
            parse_model_physics_body(0, &bob_node, Vec3::new(3.0, 6.0, 0.0), Vec3::ONE, false)
                .expect("bob physics");
        let bob_ent = app
            .world_mut()
            .spawn((bob_phys, Transform::from_xyz(3.0, 6.0, 0.0)))
            .id();
        app.world_mut().spawn(PhysicsConstraintRunner {
            slot: 0,
            node_id: "c-pendulum".to_owned(),
            kind: ConstraintKind::Distance,
            body_a_node_id: "anchor-a".to_owned(),
            target_node_id: "pendulum-bob".to_owned(),
            local_anchor: Vec3::ZERO,
            local_rotation_deg: Vec3::ZERO,
            local_scale: Vec3::ONE,
            min_angle_deg: 0.0,
            max_angle_deg: 0.0,
            distance: 3.0,
            slide_limits: None,
            enabled: true,
        });

        // 2. Vertical Prismatic rail (`local_rotation_deg.z = 90°` rotates +X axis to +Y) with slide_limits [-1.5, 1.5].
        let rail_ent = app
            .world_mut()
            .spawn(Transform::from_xyz(-5.0, 6.0, 0.0))
            .id();
        let car_node = TwinSceneNode {
            id: "elevator-car".to_owned(),
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: true,
                disable_sync: false,
                mass: 4.0,
                shape: "box".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        let car_phys =
            parse_model_physics_body(0, &car_node, Vec3::new(-5.0, 6.0, 0.0), Vec3::ONE, false)
                .expect("car physics");
        let car_ent = app
            .world_mut()
            .spawn((car_phys, Transform::from_xyz(-5.0, 6.0, 0.0)))
            .id();
        app.world_mut().spawn(PhysicsConstraintRunner {
            slot: 0,
            node_id: "c-elevator".to_owned(),
            kind: ConstraintKind::Prismatic,
            body_a_node_id: "rail-a".to_owned(),
            target_node_id: "elevator-car".to_owned(),
            local_anchor: Vec3::ZERO,
            local_rotation_deg: Vec3::new(0.0, 0.0, 90.0),
            local_scale: Vec3::ONE,
            min_angle_deg: 0.0,
            max_angle_deg: 0.0,
            distance: 0.0,
            slide_limits: Some([-1.5, 1.5]),
            enabled: true,
        });

        app.world_mut()
            .resource_scope(|_, mut reg: Mut<NodeVisualRegistry>| {
                reg.register_root(0, "anchor-a", anchor_ent);
                reg.register_root(0, "pendulum-bob", bob_ent);
                reg.register_root(0, "rail-a", rail_ent);
                reg.register_root(0, "elevator-car", car_ent);
            });

        for _ in 0..60 {
            app.update();
        }

        let bob_tf = app
            .world()
            .entity(bob_ent)
            .get::<Transform>()
            .expect("bob tf");
        let bob_body = app
            .world()
            .entity(bob_ent)
            .get::<ModelPhysicsBody>()
            .expect("bob body");
        let dist_to_anchor = bob_tf.translation.distance(Vec3::new(0.0, 6.0, 0.0));
        assert!(
            (dist_to_anchor - 3.0).abs() < 1e-3,
            "pendulum bob must maintain exact 3.0m distance, got {dist_to_anchor}"
        );
        assert!(
            bob_tf.translation.y < 5.5 && bob_tf.translation.x < 2.9,
            "pendulum bob must swing downward and inward along arc, got {:?}",
            bob_tf.translation
        );
        assert!(bob_body.sim_position.distance(bob_tf.translation) < 1e-5);

        let car_tf = app
            .world()
            .entity(car_ent)
            .get::<Transform>()
            .expect("car tf");
        assert!(
            (car_tf.translation.x - (-5.0)).abs() < 1e-4 && car_tf.translation.z.abs() < 1e-4,
            "prismatic car must stay locked onto vertical rail X=-5, Z=0"
        );
        assert!(
            car_tf.translation.y >= 4.5 - 1e-3,
            "prismatic car must stop at lower slide limit 6.0 - 1.5 = 4.5, got {}",
            car_tf.translation.y
        );
    }
}
