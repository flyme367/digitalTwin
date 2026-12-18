//! Lightweight rigid-body dynamics & collider resolution for 3D model nodes (`物理仿真`).
//!
//! Supports all official ShanHaiBi `v4.7.14` `物理仿真` options:
//! - `enabled` (`启用物理仿真`)
//! - `dynamic` (`是否动态`)
//! - `disable_sync` (`禁用同步` — steps internal simulation state without mutating visual `Transform`)
//! - `mass` (`质量`, kg; `<= 0.0` or `!dynamic` behaves as a static/kinematic support collider)
//! - `shape` (`形状`: `box`, `sphere`, `cylinder`, `capsule`, `convexHull`, `mesh`)
//! - Optional `restitution` (`恢复系数`) and `friction` (`摩擦力`) properties

use bevy::prelude::*;
use digitaltwin_scene::{TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneNode};

use crate::node_props::{prop_bool_opt as prop_bool, prop_f32_opt as prop_f32, prop_str};

/// Supported rigid-body collider primitives for model physics simulation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ModelColliderShape {
    /// Axis-aligned / local-scaled bounding box (`盒体` / `box` / `mesh` / `convexHull`).
    #[default]
    Box,
    /// Bounding sphere (`球体` / `sphere`).
    Sphere,
    /// Upright cylinder or capsule (`圆柱` / `胶囊体` / `cylinder` / `capsule`).
    Cylinder,
}

impl ModelColliderShape {
    /// Parses an authored `physics.shape` or `extra_props["physicsShape" | "physics-type"]` token.
    #[must_use]
    pub fn from_prop_str(raw: &str) -> Self {
        let norm = raw.trim().to_ascii_lowercase();
        if norm.contains("sphere") || norm.contains("球") {
            Self::Sphere
        } else if norm.contains("cylinder")
            || norm.contains("capsule")
            || norm.contains("圆柱")
            || norm.contains("胶囊")
        {
            Self::Cylinder
        } else {
            Self::Box
        }
    }
}

/// Active rigid-body physics component attached to a model root entity when `启用物理仿真` is on.
#[derive(Component, Debug, Clone)]
pub struct ModelPhysicsBody {
    /// Canvas slot (`0..31`) isolating physics worlds per viewport.
    pub slot: usize,
    /// Owning scene node ID so live editor selection pauses gravity without slot respawn.
    pub node_id: String,
    /// True when gravity & collision impulses integrate velocity (`是否动态 && mass > 0`).
    pub dynamic: bool,
    /// When true (`禁用同步`), internal `sim_position` steps without writing back to `Transform`.
    pub disable_sync: bool,
    /// True while the node is actively selected in the editor so gizmo/inspector edits don't fight gravity.
    pub paused_by_selection: bool,
    /// Body mass in kg (`> 0.0` for dynamic bodies, `0.0` for static colliders).
    pub mass: f32,
    /// Bounciness coefficient (`0.0..=1.0`).
    pub restitution: f32,
    /// Tangential surface friction coefficient (`0.0..=1.0`).
    pub friction: f32,
    /// Collider geometry primitive.
    pub shape: ModelColliderShape,
    /// World-space half-extents (`>= 0.05` on each axis).
    pub half_extents: Vec3,
    /// Initial spawn translation restored when `重置物理模拟` (`reset-physics`) triggers.
    pub initial_position: Vec3,
    /// Initial spawn rotation restored when `重置物理模拟` (`reset-physics`) triggers.
    pub initial_rotation: Quat,
    /// Monotonic reset revision parsed from `physicsResetRevision` / `fxResetRevision`.
    pub reset_revision: u64,
    /// True when an in-place physics reset has been queued for the next simulation step.
    pub pending_reset: bool,
    /// Current simulated world/local translation.
    pub sim_position: Vec3,
    /// Current linear velocity in m/s.
    pub linear_velocity: Vec3,
    /// True once the body has settled on a support surface with negligible velocity.
    pub sleeping: bool,
}

impl ModelPhysicsBody {
    /// Effective bounding sphere radius for `Sphere` / `Cylinder` contact checks.
    #[inline]
    #[must_use]
    pub fn effective_radius(&self) -> f32 {
        match self.shape {
            ModelColliderShape::Sphere => self
                .half_extents
                .x
                .max(self.half_extents.y)
                .max(self.half_extents.z),
            ModelColliderShape::Cylinder => self.half_extents.x.max(self.half_extents.z),
            ModelColliderShape::Box => self.half_extents.length(),
        }
    }

    /// Restores `sim_position`, `linear_velocity`, `sleeping`, and (unless `disable_sync`)
    /// `tf.translation` + `tf.rotation` back to their initial authored pose.
    pub fn reset_to_initial(&mut self, tf: &mut Transform) {
        self.sim_position = self.initial_position;
        self.linear_velocity = Vec3::ZERO;
        self.sleeping = false;
        self.pending_reset = false;
        if !self.disable_sync {
            tf.translation = self.initial_position;
            tf.rotation = self.initial_rotation;
        }
    }

    /// Applies an updated `physicsResetRevision` / `fxResetRevision`, returning `true` when reset occurred.
    pub fn sync_reset_revision(&mut self, next_revision: u64, tf: &mut Transform) -> bool {
        if next_revision != self.reset_revision {
            self.reset_revision = next_revision;
            self.reset_to_initial(tf);
            return true;
        }
        false
    }
}

fn prop_u64(node: &TwinSceneNode, keys: &[&str]) -> Option<u64> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Int(v)) if *v >= 0 => return u64::try_from(*v).ok(),
            Some(TwinPropValue::Float(v)) if v.is_finite() && *v >= 0.0 => {
                return Some(v.trunc() as u64);
            }
            Some(TwinPropValue::Str(s)) => {
                if let Ok(parsed) = s.trim().parse::<u64>() {
                    return Some(parsed);
                }
            }
            _ => {}
        }
    }
    None
}

/// Parses the monotonic physics reset revision from `node.extra_props` (`physicsResetRevision` / `fxResetRevision`).
#[must_use]
pub fn parse_physics_reset_revision(node: &TwinSceneNode) -> u64 {
    prop_u64(node, &["physicsResetRevision", "fxResetRevision"]).unwrap_or(0)
}

fn estimate_local_half_extents(node: &TwinSceneNode, local_scale: Vec3) -> Vec3 {
    let abs_scale = local_scale.abs().max(Vec3::splat(0.05));
    let base_size = match &node.payload {
        Some(TwinNodePayload::Primitive {
            shape,
            radius,
            width,
            height,
            depth,
            ..
        }) => match shape {
            TwinPrimitiveShape::Sphere => {
                let d = (radius.abs().max(0.05)) * 2.0;
                Vec3::splat(d)
            }
            TwinPrimitiveShape::Cylinder | TwinPrimitiveShape::Cone => {
                let d = (radius.abs().max(0.05)) * 2.0;
                Vec3::new(d, height.abs().max(0.05), d)
            }
            TwinPrimitiveShape::Plane | TwinPrimitiveShape::PolygonPlane => {
                Vec3::new(width.abs().max(0.1), 0.1, depth.abs().max(0.1))
            }
            _ => Vec3::new(
                width.abs().max(0.1),
                height.abs().max(0.1),
                depth.abs().max(0.1),
            ),
        },
        _ => Vec3::ONE,
    };
    (base_size * abs_scale * 0.5).max(Vec3::splat(0.05))
}

/// Parses [`ModelPhysicsBody`] when `node` has `启用物理仿真` enabled via `node.physics` or `extra_props`.
#[must_use]
pub fn parse_model_physics_body(
    slot: usize,
    node: &TwinSceneNode,
    local_translation: Vec3,
    local_scale: Vec3,
    selected_in_editor: bool,
) -> Option<ModelPhysicsBody> {
    let cfg = node.physics.as_ref();
    let enabled = cfg
        .map(|c| c.enabled)
        .or_else(|| prop_bool(node, &["enablePhysics", "enable-physics", "physicsEnabled"]))
        .unwrap_or(false);
    if !enabled {
        return None;
    }

    let raw_dynamic = cfg
        .map(|c| c.dynamic)
        .or_else(|| prop_bool(node, &["dynamic", "physicsDynamic"]))
        .unwrap_or(false);
    let disable_sync = cfg
        .map(|c| c.disable_sync)
        .or_else(|| prop_bool(node, &["disable-sync", "disableSync"]))
        .unwrap_or(false);
    let raw_mass = cfg
        .map(|c| c.mass)
        .or_else(|| prop_f32(node, &["mass", "physicsMass"]))
        .unwrap_or(if raw_dynamic { 1.0 } else { 0.0 });
    let mass = if raw_mass.is_finite() {
        raw_mass.clamp(0.0, 100_000.0)
    } else {
        0.0
    };
    let effective_mass = if raw_dynamic && mass <= 1e-5 {
        1.0
    } else {
        mass
    };
    let dynamic = raw_dynamic && effective_mass > 1e-5;

    let shape_str = cfg
        .map(|c| c.shape.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| prop_str(node, &["physicsShape", "physics-shape", "physics-type"]))
        .unwrap_or("box");
    let shape = ModelColliderShape::from_prop_str(shape_str);

    let restitution = prop_f32(node, &["restitution", "bounciness"])
        .unwrap_or(0.25)
        .clamp(0.0, 0.98);
    let friction = prop_f32(node, &["friction"]).unwrap_or(0.5).clamp(0.0, 1.0);

    let safe_pos = if local_translation.is_finite() {
        local_translation
    } else {
        Vec3::ZERO
    };
    let rot_deg = node.rotation_deg;
    let initial_rotation = if rot_deg.iter().all(|v| v.is_finite()) {
        Quat::from_euler(
            EulerRot::YXZ,
            rot_deg[1].to_radians(),
            rot_deg[0].to_radians(),
            rot_deg[2].to_radians(),
        )
    } else {
        Quat::IDENTITY
    };
    let reset_revision = parse_physics_reset_revision(node);

    Some(ModelPhysicsBody {
        slot,
        node_id: node.id.clone(),
        dynamic,
        disable_sync,
        paused_by_selection: selected_in_editor,
        mass: effective_mass,
        restitution,
        friction,
        shape,
        half_extents: estimate_local_half_extents(node, local_scale),
        initial_position: safe_pos,
        initial_rotation,
        reset_revision,
        pending_reset: false,
        sim_position: safe_pos,
        linear_velocity: Vec3::ZERO,
        sleeping: false,
    })
}

const GRAVITY_Y: f32 = -9.81;
const MAX_PHYSICS_DT: f32 = 1.0 / 30.0;
const SLEEP_SPEED_SQ: f32 = 1e-4;
const DEFAULT_FLOOR_Y: f32 = 0.0;

#[derive(Clone, Copy)]
struct ColliderSnapshot {
    entity: Entity,
    slot: usize,
    dynamic: bool,
    mass: f32,
    restitution: f32,
    friction: f32,
    shape: ModelColliderShape,
    half_extents: Vec3,
    position: Vec3,
}

fn compute_aabb_penetration(
    pos_a: Vec3,
    half_a: Vec3,
    pos_b: Vec3,
    half_b: Vec3,
) -> Option<(Vec3, f32)> {
    let delta = pos_a - pos_b;
    let overlap = (half_a + half_b) - delta.abs();
    if overlap.x <= 0.0 || overlap.y <= 0.0 || overlap.z <= 0.0 {
        return None;
    }
    if overlap.y <= overlap.x && overlap.y <= overlap.z {
        let sign = if delta.y >= 0.0 { 1.0 } else { -1.0 };
        Some((Vec3::new(0.0, sign, 0.0), overlap.y))
    } else if overlap.x <= overlap.z {
        let sign = if delta.x >= 0.0 { 1.0 } else { -1.0 };
        Some((Vec3::new(sign, 0.0, 0.0), overlap.x))
    } else {
        let sign = if delta.z >= 0.0 { 1.0 } else { -1.0 };
        Some((Vec3::new(0.0, 0.0, sign), overlap.z))
    }
}

fn compute_contact(
    pos_a: Vec3,
    shape_a: ModelColliderShape,
    half_a: Vec3,
    other: &ColliderSnapshot,
) -> Option<(Vec3, f32)> {
    if shape_a == ModelColliderShape::Sphere && other.shape == ModelColliderShape::Sphere {
        let r_a = half_a.x.max(half_a.y).max(half_a.z);
        let r_b = other
            .half_extents
            .x
            .max(other.half_extents.y)
            .max(other.half_extents.z);
        let delta = pos_a - other.position;
        let dist_sq = delta.length_squared();
        let min_dist = r_a + r_b;
        if dist_sq >= min_dist * min_dist {
            return None;
        }
        let dist = dist_sq.sqrt();
        let normal = if dist > 1e-5 { delta / dist } else { Vec3::Y };
        return Some((normal, min_dist - dist));
    }
    compute_aabb_penetration(pos_a, half_a, other.position, other.half_extents)
}

/// Integrates gravity, ground support, and rigid-body collider contacts for [`ModelPhysicsBody`] entities.
pub fn step_model_rigid_bodies(
    time: Option<Res<Time>>,
    visual_registry: Option<Res<crate::registry::NodeVisualRegistry>>,
    mut bodies_q: Query<(Entity, &mut ModelPhysicsBody, &mut Transform)>,
) {
    let dt = time
        .map(|t| t.delta_secs())
        .unwrap_or(1.0 / 60.0)
        .clamp(0.0, MAX_PHYSICS_DT);
    if dt <= 1e-6 {
        return;
    }

    let is_paused = |body: &ModelPhysicsBody| -> bool {
        body.paused_by_selection
            || visual_registry
                .as_deref()
                .is_some_and(|reg| reg.is_selected_in_editor(body.slot, &body.node_id))
    };

    for (_, mut body, mut tf) in &mut bodies_q {
        if body.pending_reset {
            body.reset_to_initial(&mut tf);
        }
    }

    let mut snapshots: Vec<ColliderSnapshot> = Vec::with_capacity(bodies_q.iter().len());
    let mut any_active_dynamic = false;
    for (entity, body, tf) in &bodies_q {
        let paused = is_paused(body);
        if body.dynamic && !paused && !body.sleeping {
            any_active_dynamic = true;
        }
        snapshots.push(ColliderSnapshot {
            entity,
            slot: body.slot,
            dynamic: body.dynamic && !paused,
            mass: body.mass,
            restitution: body.restitution,
            friction: body.friction,
            shape: body.shape,
            half_extents: body.half_extents,
            position: if paused && !body.disable_sync {
                tf.translation
            } else {
                body.sim_position
            },
        });
    }
    if !any_active_dynamic {
        for (_, mut body, tf) in &mut bodies_q {
            if is_paused(&body)
                && !body.disable_sync
                && tf.translation.is_finite()
                && body.sim_position.distance_squared(tf.translation) > 1e-10
            {
                body.sim_position = tf.translation;
                body.linear_velocity = Vec3::ZERO;
                body.sleeping = false;
            }
        }
        return;
    }

    for (entity, mut body, mut tf) in &mut bodies_q {
        if is_paused(&body) {
            if !body.disable_sync
                && tf.translation.is_finite()
                && body.sim_position.distance_squared(tf.translation) > 1e-10
            {
                body.sim_position = tf.translation;
                body.linear_velocity = Vec3::ZERO;
                body.sleeping = false;
            }
            continue;
        }
        if !body.dynamic || body.sleeping {
            continue;
        }

        body.linear_velocity.y += GRAVITY_Y * dt;
        // Mild air drag for numerical stability.
        let air_damping = (1.0 - 0.05 * dt).clamp(0.9, 1.0);
        body.linear_velocity *= air_damping;

        let mut next_pos = body.sim_position + body.linear_velocity * dt;
        let mut supported = false;

        // 1. Default ground floor (`Y = 0.0`) support plane.
        let floor_min_y = DEFAULT_FLOOR_Y + body.half_extents.y;
        if next_pos.y < floor_min_y {
            next_pos.y = floor_min_y;
            if body.linear_velocity.y < 0.0 {
                if -body.linear_velocity.y > 0.35 {
                    body.linear_velocity.y = -body.linear_velocity.y * body.restitution;
                } else {
                    body.linear_velocity.y = 0.0;
                    supported = true;
                }
                let tangent_damp = (1.0 - body.friction * 8.0 * dt).clamp(0.0, 1.0);
                body.linear_velocity.x *= tangent_damp;
                body.linear_velocity.z *= tangent_damp;
            }
        }

        // 2. Pairwise contact resolution against same-slot static and dynamic colliders.
        for other in &snapshots {
            if other.entity == entity || other.slot != body.slot {
                continue;
            }
            let Some((normal, penetration)) =
                compute_contact(next_pos, body.shape, body.half_extents, other)
            else {
                continue;
            };

            let share = if other.dynamic && other.mass > 1e-5 {
                let total_m = (body.mass + other.mass).max(1e-4);
                other.mass / total_m
            } else {
                1.0
            };
            next_pos += normal * (penetration * share);

            let vn = body.linear_velocity.dot(normal);
            if vn < 0.0 {
                let combined_rest = (body.restitution + other.restitution) * 0.5;
                let bounce_v = if -vn > 0.35 { -vn * combined_rest } else { 0.0 };
                let tangent_v = body.linear_velocity - normal * vn;
                let combined_friction = (body.friction + other.friction) * 0.5;
                let tangent_scale = (1.0 - combined_friction * 8.0 * dt).clamp(0.0, 1.0);
                body.linear_velocity = tangent_v * tangent_scale + normal * bounce_v;
                if normal.y > 0.5 && bounce_v <= 1e-4 {
                    supported = true;
                }
            }
        }

        body.sim_position = next_pos;
        if supported && body.linear_velocity.length_squared() < SLEEP_SPEED_SQ {
            body.linear_velocity = Vec3::ZERO;
            body.sleeping = true;
        }

        if !body.disable_sync
            && tf.translation.distance_squared(next_pos) > 1e-10
            && next_pos.is_finite()
        {
            tf.translation = next_pos;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::TwinPhysicsConfig;

    #[test]
    fn dynamic_body_falls_bounces_and_settles_on_static_collider_and_respects_disable_sync() {
        let mut app = App::new();
        app.add_systems(PostUpdate, step_model_rigid_bodies);

        // Static platform box centered at Y=1.0 with half_y=0.5 (top surface at Y=1.5).
        let mut platform_node = TwinSceneNode {
            id: "platform".to_owned(),
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: false,
                disable_sync: false,
                mass: 0.0,
                shape: "box".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        platform_node
            .extra_props
            .insert("restitution".to_owned(), TwinPropValue::Float(0.2));

        let platform_body = parse_model_physics_body(
            0,
            &platform_node,
            Vec3::new(0.0, 1.0, 0.0),
            Vec3::new(4.0, 1.0, 4.0),
            false,
        )
        .expect("static platform body should parse");
        assert!(!platform_body.dynamic);
        app.world_mut()
            .spawn((platform_body, Transform::from_xyz(0.0, 1.0, 0.0)));

        // Dynamic crate centered at Y=3.0 with half_y=0.5 (bottom rests at Y=1.5 -> center Y=2.0).
        let crate_node = TwinSceneNode {
            id: "crate".to_owned(),
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: true,
                disable_sync: false,
                mass: 5.0,
                shape: "box".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        let crate_body =
            parse_model_physics_body(0, &crate_node, Vec3::new(0.0, 3.0, 0.0), Vec3::ONE, false)
                .expect("dynamic crate body should parse");
        assert!(crate_body.dynamic);
        let crate_ent = app
            .world_mut()
            .spawn((crate_body, Transform::from_xyz(0.0, 3.0, 0.0)))
            .id();

        // Dynamic sphere with `disable_sync = true` at X=8.0, Y=2.0.
        let unsynced_node = TwinSceneNode {
            id: "unsynced".to_owned(),
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: true,
                disable_sync: true,
                mass: 2.0,
                shape: "sphere".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        let unsynced_body = parse_model_physics_body(
            0,
            &unsynced_node,
            Vec3::new(8.0, 2.0, 0.0),
            Vec3::ONE,
            false,
        )
        .expect("unsynced sphere should parse");
        let unsynced_ent = app
            .world_mut()
            .spawn((unsynced_body, Transform::from_xyz(8.0, 2.0, 0.0)))
            .id();

        for _ in 0..90 {
            app.update();
        }

        let crate_tf = app
            .world()
            .entity(crate_ent)
            .get::<Transform>()
            .expect("crate Transform");
        assert!(
            (crate_tf.translation.y - 2.0).abs() < 0.08,
            "dynamic crate must land on top of static platform at Y≈2.0, got {}",
            crate_tf.translation.y
        );

        let unsynced_tf = app
            .world()
            .entity(unsynced_ent)
            .get::<Transform>()
            .expect("unsynced Transform");
        let unsynced_phys = app
            .world()
            .entity(unsynced_ent)
            .get::<ModelPhysicsBody>()
            .expect("unsynced ModelPhysicsBody");
        assert!(
            (unsynced_tf.translation.y - 2.0).abs() < 1e-5,
            "disable_sync=true must preserve visual Transform.translation.y at 2.0"
        );
        assert!(
            unsynced_phys.sim_position.y < 1.0,
            "internal sim_position must still integrate gravity down toward floor"
        );
    }

    #[test]
    fn physics_reset_revision_and_pending_reset_restore_initial_pose_and_clear_velocity() {
        let mut app = App::new();
        app.add_systems(PostUpdate, step_model_rigid_bodies);

        let mut node = TwinSceneNode {
            id: "falling-box".to_owned(),
            rotation_deg: [0.0, 45.0, 0.0],
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: true,
                disable_sync: false,
                mass: 3.0,
                shape: "box".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("physicsResetRevision".to_owned(), TwinPropValue::Int(2));
        assert_eq!(parse_physics_reset_revision(&node), 2);

        let initial_pos = Vec3::new(1.5, 4.0, -2.0);
        let body = parse_model_physics_body(0, &node, initial_pos, Vec3::ONE, false)
            .expect("dynamic body should parse");
        assert_eq!(body.reset_revision, 2);
        let expected_rot = body.initial_rotation;

        let ent = app
            .world_mut()
            .spawn((body, Transform::from_translation(initial_pos)))
            .id();

        for _ in 0..30 {
            app.update();
        }

        let fallen_y = app
            .world()
            .entity(ent)
            .get::<Transform>()
            .expect("Transform")
            .translation
            .y;
        assert!(
            fallen_y < 3.5,
            "body should have fallen below 3.5, got {fallen_y}"
        );

        // Trigger sync_reset_revision with incremented revision 3.
        {
            let mut e_mut = app.world_mut().entity_mut(ent);
            let mut tf_copy = *e_mut.get::<Transform>().expect("Transform");
            let mut body_mut = e_mut
                .get_mut::<ModelPhysicsBody>()
                .expect("ModelPhysicsBody");
            assert!(body_mut.sync_reset_revision(3, &mut tf_copy));
            assert!(!body_mut.sync_reset_revision(3, &mut tf_copy));
            assert_eq!(body_mut.sim_position, initial_pos);
            assert_eq!(body_mut.linear_velocity, Vec3::ZERO);
            assert!(!body_mut.sleeping);
            *e_mut.get_mut::<Transform>().expect("Transform") = tf_copy;
        }

        let reset_tf = app
            .world()
            .entity(ent)
            .get::<Transform>()
            .expect("Transform");
        assert!(reset_tf.translation.distance(initial_pos) < 1e-5);
        assert!(reset_tf.rotation.angle_between(expected_rot) < 1e-5);

        // Let it fall again, then queue `pending_reset = true` and verify `step_model_rigid_bodies` resets it.
        for _ in 0..10 {
            app.update();
        }
        app.world_mut()
            .entity_mut(ent)
            .get_mut::<ModelPhysicsBody>()
            .expect("ModelPhysicsBody")
            .pending_reset = true;
        app.update();
        let after_pending = app
            .world()
            .entity(ent)
            .get::<ModelPhysicsBody>()
            .expect("ModelPhysicsBody");
        assert!(!after_pending.pending_reset);
        // After resetting at top of frame, one gravity dt step occurred from initial_pos (Y ≈ 4.0).
        assert!(after_pending.sim_position.y > 3.95);
    }
}
