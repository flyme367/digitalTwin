//! Lightweight rigid-body dynamics & collider resolution for 3D model nodes (`物理仿真`).
//!
//! Supports all official ShanHaiBi `v4.7.14` `物理仿真` options:
//! - `enabled` (`启用物理仿真`)
//! - `dynamic` (`是否动态`)
//! - `disable_sync` (`禁用同步` — steps internal simulation state without mutating visual `Transform`)
//! - `mass` (`质量`, kg; `<= 0.0` or `!dynamic` behaves as a static/kinematic support collider)
//! - `shape` (`形状`: `box`, `sphere`, `cylinder`, `capsule`, `convexHull`, `mesh`)
//! - Optional `restitution` (`恢复系数`) and `friction` (`摩擦力`) properties

use std::sync::Arc;

use bevy::{
    mesh::{Indices, VertexAttributeValues},
    platform::collections::HashMap,
    prelude::*,
};
use digitaltwin_scene::{TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneNode};

use crate::node_props::{prop_bool_opt as prop_bool, prop_f32_opt as prop_f32, prop_str};

/// Supported rigid-body collider primitives for model physics simulation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ModelColliderShape {
    /// Axis-aligned / local-scaled bounding box (`盒体` / `box`).
    #[default]
    Box,
    /// Bounding sphere (`球体` / `sphere`).
    Sphere,
    /// Upright cylinder (`圆柱` / `cylinder`).
    Cylinder,
    /// Upright capsule (`胶囊体` / `capsule`).
    Capsule,
    /// Convex hull collider approximated from mesh bounds (`凸包` / `convexHull`).
    ConvexHull,
    /// Triangle-mesh / compound collider backed by registered mesh bounds (`网格` / `mesh`).
    Mesh,
}

impl ModelColliderShape {
    /// Parses an authored `physics.shape` or `extra_props["physicsShape" | "physics-type"]` token.
    #[must_use]
    pub fn from_prop_str(raw: &str) -> Self {
        let norm = raw.trim().to_ascii_lowercase();
        if norm.contains("sphere") || norm.contains("球") {
            Self::Sphere
        } else if norm.contains("capsule") || norm.contains("胶囊") {
            Self::Capsule
        } else if norm.contains("cylinder") || norm.contains("圆柱") {
            Self::Cylinder
        } else if norm.contains("convex") || norm.contains("hull") || norm.contains("凸包") {
            Self::ConvexHull
        } else if norm.contains("mesh") || norm.contains("网格") {
            Self::Mesh
        } else {
            Self::Box
        }
    }
}

/// Cached local-space convex hull point cloud & triangle soup extracted from a Bevy [`Mesh`]
/// for narrow-phase GJK/EPA (`ConvexHull`) and triangle-level (`Mesh`) collision detection (`DEF-TWIN-14`).
#[derive(Debug, Clone)]
pub struct PhysicsMeshCollider {
    /// Local-space vertices used as the convex-hull support set.
    pub vertices: Vec<Vec3>,
    /// Local-space triangles `[v0, v1, v2]` used for triangle-level narrow-phase collisions.
    pub triangles: Vec<[Vec3; 3]>,
    /// Cached local-space bounding sphere center for O(1) mesh broad-phase rejection.
    pub local_center: Vec3,
    /// Cached local-space bounding sphere radius for O(1) mesh broad-phase rejection.
    pub bounding_radius: f32,
}

impl PhysicsMeshCollider {
    /// Extracts bounded local-space convex-hull vertices and triangles from `mesh` scaled by `scale`.
    #[must_use]
    pub fn from_mesh(mesh: &Mesh, scale: Vec3) -> Option<Self> {
        let VertexAttributeValues::Float32x3(positions) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)?
        else {
            return None;
        };
        if positions.len() < 3 {
            return None;
        }
        let s = Vec3::new(
            if scale.x.is_finite() && scale.x.abs() > 1e-4 {
                scale.x
            } else {
                1.0
            },
            if scale.y.is_finite() && scale.y.abs() > 1e-4 {
                scale.y
            } else {
                1.0
            },
            if scale.z.is_finite() && scale.z.abs() > 1e-4 {
                scale.z
            } else {
                1.0
            },
        );
        const MAX_TRIS: usize = 2_048;
        const MAX_HULL_VERTS: usize = 256;
        let raw_tri_count = match mesh.indices() {
            Some(Indices::U16(idx)) => idx.len() / 3,
            Some(Indices::U32(idx)) => idx.len() / 3,
            None => positions.len() / 3,
        };
        if raw_tri_count == 0 {
            return None;
        }
        let tri_stride = (raw_tri_count / MAX_TRIS).max(1);
        let mut triangles = Vec::with_capacity((raw_tri_count / tri_stride).min(MAX_TRIS));
        let mut push_tri = |i0: usize, i1: usize, i2: usize| {
            let (Some(p0), Some(p1), Some(p2)) =
                (positions.get(i0), positions.get(i1), positions.get(i2))
            else {
                return;
            };
            let v0 = Vec3::from_array(*p0) * s;
            let v1 = Vec3::from_array(*p1) * s;
            let v2 = Vec3::from_array(*p2) * s;
            if v0.is_finite()
                && v1.is_finite()
                && v2.is_finite()
                && (v1 - v0).cross(v2 - v0).length_squared() > 1e-10
            {
                triangles.push([v0, v1, v2]);
            }
        };
        match mesh.indices() {
            Some(Indices::U16(idx)) => {
                for t in (0..raw_tri_count).step_by(tri_stride) {
                    push_tri(
                        usize::from(idx[t * 3]),
                        usize::from(idx[t * 3 + 1]),
                        usize::from(idx[t * 3 + 2]),
                    );
                }
            }
            Some(Indices::U32(idx)) => {
                for t in (0..raw_tri_count).step_by(tri_stride) {
                    push_tri(
                        idx[t * 3] as usize,
                        idx[t * 3 + 1] as usize,
                        idx[t * 3 + 2] as usize,
                    );
                }
            }
            None => {
                for t in (0..raw_tri_count).step_by(tri_stride) {
                    push_tri(t * 3, t * 3 + 1, t * 3 + 2);
                }
            }
        }
        if triangles.is_empty() {
            return None;
        }
        let vert_stride = (positions.len() / MAX_HULL_VERTS).max(1);
        let mut vertices: Vec<Vec3> = positions
            .iter()
            .step_by(vert_stride)
            .filter_map(|p| {
                let v = Vec3::from_array(*p) * s;
                v.is_finite().then_some(v)
            })
            .collect();
        if vertices.is_empty() {
            return None;
        }
        let mut bmin = Vec3::splat(f32::INFINITY);
        let mut bmax = Vec3::splat(f32::NEG_INFINITY);
        for tri in &triangles {
            for &v in tri {
                bmin = bmin.min(v);
                bmax = bmax.max(v);
            }
        }
        let local_center = (bmin + bmax) * 0.5;
        let bounding_radius = triangles
            .iter()
            .flat_map(|t| t.iter())
            .map(|&v| v.distance_squared(local_center))
            .fold(0.0_f32, f32::max)
            .sqrt();
        vertices.shrink_to_fit();
        triangles.shrink_to_fit();
        Some(Self {
            vertices,
            triangles,
            local_center,
            bounding_radius,
        })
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
    /// Current simulated world/local orientation (`DEF-TWIN-14`).
    pub sim_rotation: Quat,
    /// Current linear velocity in m/s.
    pub linear_velocity: Vec3,
    /// Current angular velocity in rad/s.
    pub angular_velocity: Vec3,
    /// Optional cached local-space convex hull & triangle soup for `ConvexHull` / `Mesh` colliders (`DEF-TWIN-14`).
    pub collider_mesh: Option<Arc<PhysicsMeshCollider>>,
    /// True once `half_extents` has been synchronized from registered mesh world bounds.
    pub bounds_synced_from_mesh: bool,
    /// True once the body has settled on a support surface with negligible velocity.
    pub sleeping: bool,
}

impl ModelPhysicsBody {
    /// Effective bounding sphere radius for `Sphere` / `Cylinder` / `Capsule` contact checks.
    #[inline]
    #[must_use]
    pub fn effective_radius(&self) -> f32 {
        match self.shape {
            ModelColliderShape::Sphere => self
                .half_extents
                .x
                .max(self.half_extents.y)
                .max(self.half_extents.z),
            ModelColliderShape::Cylinder | ModelColliderShape::Capsule => {
                self.half_extents.x.max(self.half_extents.z)
            }
            ModelColliderShape::ConvexHull => self.half_extents.length() * 0.92,
            ModelColliderShape::Box | ModelColliderShape::Mesh => self.half_extents.length(),
        }
    }

    /// Restores `sim_position`, `linear_velocity`, `angular_velocity`, `sleeping`, and
    /// (unless `disable_sync`) `tf.translation` + `tf.rotation` back to their initial authored pose.
    pub fn reset_to_initial(&mut self, tf: &mut Transform) {
        self.sim_position = self.initial_position;
        self.sim_rotation = self.initial_rotation;
        self.linear_velocity = Vec3::ZERO;
        self.angular_velocity = Vec3::ZERO;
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
        sim_rotation: initial_rotation,
        linear_velocity: Vec3::ZERO,
        angular_velocity: Vec3::ZERO,
        collider_mesh: None,
        bounds_synced_from_mesh: matches!(node.payload, Some(TwinNodePayload::Primitive { .. })),
        sleeping: false,
    })
}

const GRAVITY_Y: f32 = -9.81;
const MAX_PHYSICS_DT: f32 = 1.0 / 30.0;
const SLEEP_SPEED_SQ: f32 = 1e-4;
const DEFAULT_FLOOR_Y: f32 = 0.0;

#[derive(Clone)]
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
    rotation: Quat,
    mesh_collider: Option<Arc<PhysicsMeshCollider>>,
}

/// Exact 15-axis Separating Axis Theorem (SAT) OBB vs OBB contact test (`DEF-TWIN-14`).
/// Returns `(normal, penetration)` with `normal` pointing from B to A.
#[must_use]
pub fn compute_obb_obb_sat(
    pos_a: Vec3,
    rot_a: Quat,
    half_a: Vec3,
    pos_b: Vec3,
    rot_b: Quat,
    half_b: Vec3,
) -> Option<(Vec3, f32)> {
    let ax_a = [rot_a * Vec3::X, rot_a * Vec3::Y, rot_a * Vec3::Z];
    let ax_b = [rot_b * Vec3::X, rot_b * Vec3::Y, rot_b * Vec3::Z];
    let t = pos_a - pos_b;
    let ha = half_a.to_array();
    let hb = half_b.to_array();

    let mut min_overlap = f32::INFINITY;
    let mut best_axis = Vec3::Y;

    let mut test_axis = |raw_axis: Vec3| -> bool {
        let len_sq = raw_axis.length_squared();
        if len_sq < 1e-8 {
            return true;
        }
        let n = raw_axis / len_sq.sqrt();
        let ra = n.dot(ax_a[0]).abs() * ha[0]
            + n.dot(ax_a[1]).abs() * ha[1]
            + n.dot(ax_a[2]).abs() * ha[2];
        let rb = n.dot(ax_b[0]).abs() * hb[0]
            + n.dot(ax_b[1]).abs() * hb[1]
            + n.dot(ax_b[2]).abs() * hb[2];
        let dist = t.dot(n).abs();
        let overlap = (ra + rb) - dist;
        if overlap <= 0.0 {
            return false;
        }
        if overlap < min_overlap {
            min_overlap = overlap;
            best_axis = if t.dot(n) >= 0.0 { n } else { -n };
        }
        true
    };

    for a in ax_a {
        if !test_axis(a) {
            return None;
        }
    }
    for b in ax_b {
        if !test_axis(b) {
            return None;
        }
    }
    for a in ax_a {
        for b in ax_b {
            if !test_axis(a.cross(b)) {
                return None;
            }
        }
    }
    if min_overlap.is_finite() && min_overlap > 0.0 {
        Some((best_axis.normalize_or(Vec3::Y), min_overlap))
    } else {
        None
    }
}

fn compute_sphere_obb_contact(
    sphere_pos: Vec3,
    radius: f32,
    box_pos: Vec3,
    box_rot: Quat,
    box_half: Vec3,
) -> Option<(Vec3, f32)> {
    let inv_rot = box_rot.inverse();
    let local_s = inv_rot * (sphere_pos - box_pos);
    let closest = local_s.clamp(-box_half, box_half);
    let diff = local_s - closest;
    let dist_sq = diff.length_squared();
    if dist_sq >= radius * radius {
        return None;
    }
    if dist_sq > 1e-10 {
        let dist = dist_sq.sqrt();
        let normal = (box_rot * (diff / dist)).normalize_or(Vec3::Y);
        return Some((normal, radius - dist));
    }
    // Sphere center lies inside the OBB: push out along nearest face.
    let dx = box_half.x - local_s.x.abs();
    let dy = box_half.y - local_s.y.abs();
    let dz = box_half.z - local_s.z.abs();
    let (local_n, face_d) = if dy <= dx && dy <= dz {
        (
            Vec3::new(0.0, if local_s.y >= 0.0 { 1.0 } else { -1.0 }, 0.0),
            dy,
        )
    } else if dx <= dz {
        (
            Vec3::new(if local_s.x >= 0.0 { 1.0 } else { -1.0 }, 0.0, 0.0),
            dx,
        )
    } else {
        (
            Vec3::new(0.0, 0.0, if local_s.z >= 0.0 { 1.0 } else { -1.0 }),
            dz,
        )
    };
    Some(((box_rot * local_n).normalize_or(Vec3::Y), radius + face_d))
}

fn support_point(
    pos: Vec3,
    rot: Quat,
    shape: ModelColliderShape,
    half: Vec3,
    mesh: Option<&PhysicsMeshCollider>,
    world_dir: Vec3,
) -> Vec3 {
    let dir = world_dir.normalize_or(Vec3::Y);
    let local_dir = rot.inverse() * dir;
    match shape {
        ModelColliderShape::Sphere => {
            let r = half.x.max(half.y).max(half.z);
            pos + dir * r
        }
        ModelColliderShape::Capsule => {
            let r = half.x.max(half.z);
            let hh = (half.y - r).max(0.0);
            let end_y = if local_dir.y >= 0.0 { hh } else { -hh };
            pos + rot * Vec3::new(0.0, end_y, 0.0) + dir * r
        }
        ModelColliderShape::Cylinder => {
            let r = half.x.max(half.z);
            let end_y = if local_dir.y >= 0.0 { half.y } else { -half.y };
            let horiz = Vec2::new(local_dir.x, local_dir.z);
            let (rx, rz) = if horiz.length_squared() > 1e-8 {
                let h = horiz.normalize();
                (h.x * r, h.y * r)
            } else {
                (0.0, 0.0)
            };
            pos + rot * Vec3::new(rx, end_y, rz)
        }
        ModelColliderShape::ConvexHull => {
            if let Some(mc) = mesh
                && !mc.vertices.is_empty()
            {
                let mut best_v = mc.vertices[0];
                let mut best_d = best_v.dot(local_dir);
                for &v in &mc.vertices[1..] {
                    let d = v.dot(local_dir);
                    if d > best_d {
                        best_d = d;
                        best_v = v;
                    }
                }
                return pos + rot * best_v;
            }
            // Fallback chamfered 18-point convex hull inscribed inside `0.94 * half`.
            let h = half * 0.94;
            let sx = if local_dir.x >= 0.0 { h.x } else { -h.x };
            let sy = if local_dir.y >= 0.0 { h.y } else { -h.y };
            let sz = if local_dir.z >= 0.0 { h.z } else { -h.z };
            let chamfer = [
                Vec3::new(sx, 0.0, 0.0),
                Vec3::new(0.0, sy, 0.0),
                Vec3::new(0.0, 0.0, sz),
                Vec3::new(sx * 0.85, sy * 0.85, 0.0),
                Vec3::new(sx * 0.85, 0.0, sz * 0.85),
                Vec3::new(0.0, sy * 0.85, sz * 0.85),
            ];
            let mut best_v = chamfer[0];
            let mut best_d = best_v.dot(local_dir);
            for &v in &chamfer[1..] {
                let d = v.dot(local_dir);
                if d > best_d {
                    best_d = d;
                    best_v = v;
                }
            }
            pos + rot * best_v
        }
        ModelColliderShape::Box | ModelColliderShape::Mesh => {
            let local_pt = Vec3::new(
                if local_dir.x >= 0.0 { half.x } else { -half.x },
                if local_dir.y >= 0.0 { half.y } else { -half.y },
                if local_dir.z >= 0.0 { half.z } else { -half.z },
            );
            pos + rot * local_pt
        }
    }
}

/// Pure-Rust GJK + EPA narrow-phase contact solver for convex hulls and general convex pairs (`DEF-TWIN-14`).
/// Returns `(normal, penetration)` with `normal` pointing from B to A.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn compute_convex_gjk_epa(
    pos_a: Vec3,
    rot_a: Quat,
    shape_a: ModelColliderShape,
    half_a: Vec3,
    mesh_a: Option<&PhysicsMeshCollider>,
    pos_b: Vec3,
    rot_b: Quat,
    shape_b: ModelColliderShape,
    half_b: Vec3,
    mesh_b: Option<&PhysicsMeshCollider>,
) -> Option<(Vec3, f32)> {
    let support = |dir: Vec3| -> Vec3 {
        support_point(pos_a, rot_a, shape_a, half_a, mesh_a, dir)
            - support_point(pos_b, rot_b, shape_b, half_b, mesh_b, -dir)
    };

    let init_dir = (pos_a - pos_b).normalize_or(Vec3::X);
    let p0 = support(init_dir);
    let mut simplex: Vec<Vec3> = vec![p0];
    let mut dir = -p0;
    if dir.length_squared() < 1e-10 {
        dir = Vec3::Y;
    }

    let mut enclosed = false;
    for _ in 0..32 {
        let a = support(dir);
        if a.dot(dir) < 0.0 {
            return None;
        }
        simplex.push(a);
        match simplex.len() {
            2 => {
                let b = simplex[0];
                let ab = b - a;
                let ao = -a;
                let perp = ab.cross(ao).cross(ab);
                dir = if perp.length_squared() > 1e-10 {
                    perp
                } else {
                    let alt = if ab.normalize_or(Vec3::X).dot(Vec3::Y).abs() < 0.9 {
                        Vec3::Y
                    } else {
                        Vec3::Z
                    };
                    ab.cross(alt)
                };
            }
            3 => {
                let c = simplex[0];
                let b = simplex[1];
                let ab = b - a;
                let ac = c - a;
                let ao = -a;
                let abc = ab.cross(ac);
                if abc.cross(ac).dot(ao) > 0.0 {
                    simplex.remove(1);
                    dir = ac.cross(ao).cross(ac);
                } else if ab.cross(abc).dot(ao) > 0.0 {
                    simplex.remove(0);
                    dir = ab.cross(ao).cross(ab);
                } else if abc.dot(ao) > 0.0 {
                    dir = abc;
                } else {
                    simplex.swap(0, 1);
                    dir = -abc;
                }
            }
            4 => {
                let d = simplex[0];
                let c = simplex[1];
                let b = simplex[2];
                let ab = b - a;
                let ac = c - a;
                let ad = d - a;
                let ao = -a;
                let abc = ab.cross(ac);
                let acd = ac.cross(ad);
                let adb = ad.cross(ab);
                if abc.dot(ao) > 0.0 {
                    simplex.remove(0);
                    dir = abc;
                } else if acd.dot(ao) > 0.0 {
                    simplex.remove(2);
                    dir = acd;
                } else if adb.dot(ao) > 0.0 {
                    simplex.remove(1);
                    simplex.swap(0, 1);
                    dir = adb;
                } else {
                    enclosed = true;
                    break;
                }
            }
            _ => break,
        }
        if dir.length_squared() < 1e-10 {
            enclosed = true;
            break;
        }
    }

    if !enclosed {
        return None;
    }

    // Complete degenerate simplex (<4 vertices) into a small tetrahedron so EPA can expand.
    while simplex.len() < 4 {
        let probe_dirs = [Vec3::X, Vec3::Y, Vec3::Z, -Vec3::X, -Vec3::Y, -Vec3::Z];
        let mut added = false;
        for pd in probe_dirs {
            let cand = support(pd);
            if simplex.iter().all(|p| p.distance_squared(cand) > 1e-6) {
                simplex.push(cand);
                added = true;
                break;
            }
        }
        if !added {
            return None;
        }
    }

    // EPA polytope expansion from the enclosing tetrahedron.
    let mut poly = simplex;
    let mut faces: Vec<[usize; 3]> = vec![[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];
    let centroid = (poly[0] + poly[1] + poly[2] + poly[3]) * 0.25;
    for f in &mut faces {
        let n = (poly[f[1]] - poly[f[0]]).cross(poly[f[2]] - poly[f[0]]);
        if n.dot(poly[f[0]] - centroid) < 0.0 {
            f.swap(1, 2);
        }
    }

    let mut best_normal = Vec3::Y;
    let mut best_dist = f32::INFINITY;

    for _ in 0..24 {
        let mut min_idx = None;
        let mut min_d = f32::INFINITY;
        let mut min_n = Vec3::Y;
        for (fi, f) in faces.iter().enumerate() {
            let a = poly[f[0]];
            let b = poly[f[1]];
            let c = poly[f[2]];
            let raw_n = (b - a).cross(c - a);
            let len_sq = raw_n.length_squared();
            if len_sq < 1e-12 {
                continue;
            }
            let mut n = raw_n / len_sq.sqrt();
            let mut d = n.dot(a);
            if d < 0.0 {
                n = -n;
                d = -d;
            }
            if d < min_d {
                min_d = d;
                min_n = n;
                min_idx = Some(fi);
            }
        }
        if min_idx.is_none() || !min_d.is_finite() {
            break;
        }
        best_normal = min_n;
        best_dist = min_d;

        let new_pt = support(min_n);
        let new_d = min_n.dot(new_pt);
        if (new_d - min_d) < 1e-4 || poly.len() >= 48 || faces.len() >= 96 {
            break;
        }
        let new_idx = poly.len();
        poly.push(new_pt);

        let mut horizon: Vec<(usize, usize)> = Vec::new();
        let mut kept_faces: Vec<[usize; 3]> = Vec::with_capacity(faces.len());
        for f in &faces {
            let a = poly[f[0]];
            let b = poly[f[1]];
            let c = poly[f[2]];
            let n = (b - a).cross(c - a);
            if n.dot(new_pt - a) > 0.0 {
                let edges = [(f[0], f[1]), (f[1], f[2]), (f[2], f[0])];
                for (u, v) in edges {
                    if let Some(pos) = horizon.iter().position(|&(hu, hv)| hu == v && hv == u) {
                        horizon.remove(pos);
                    } else {
                        horizon.push((u, v));
                    }
                }
            } else {
                kept_faces.push(*f);
            }
        }
        if horizon.is_empty() {
            break;
        }
        for (u, v) in horizon {
            kept_faces.push([u, v, new_idx]);
        }
        faces = kept_faces;
    }

    if best_dist.is_finite() && best_dist > 1e-6 {
        // In Minkowski difference `A - B`, moving `A` by `-best_normal * best_dist` separates `A` from `B`.
        let sep_normal = (-best_normal).normalize_or(Vec3::Y);
        Some((sep_normal, best_dist))
    } else {
        None
    }
}

/// Computes the exact closest point on triangle `(a, b, c)` to query point `p` (Ericson, RTCD 5.1.5).
#[must_use]
pub fn closest_point_on_triangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3) -> Vec3 {
    let ab = b - a;
    let ac = c - a;
    let ap = p - a;
    let d1 = ab.dot(ap);
    let d2 = ac.dot(ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let bp = p - b;
    let d3 = ab.dot(bp);
    let d4 = ac.dot(bp);
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        let v = d1 / (d1 - d3).max(1e-12);
        return a + ab * v;
    }
    let cp = p - c;
    let d5 = ab.dot(cp);
    let d6 = ac.dot(cp);
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        let w = d2 / (d2 - d6).max(1e-12);
        return a + ac * w;
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6)).max(1e-12);
        return b + (c - b) * w;
    }
    let denom = 1.0 / (va + vb + vc).max(1e-12);
    let v = vb * denom;
    let w = vc * denom;
    a + ab * v + ac * w
}

fn shape_support_extent_along(
    rot: Quat,
    shape: ModelColliderShape,
    half: Vec3,
    mesh: Option<&PhysicsMeshCollider>,
    world_dir: Vec3,
) -> f32 {
    let dir = world_dir.normalize_or(Vec3::Y);
    let s = support_point(Vec3::ZERO, rot, shape, half, mesh, dir);
    s.dot(dir).abs().max(0.05)
}

/// Triangle-level narrow-phase contact test between a convex body `A` and triangle-mesh body `B` (`DEF-TWIN-14`).
/// Returns `(normal, penetration)` with `normal` pointing from `B` (mesh) toward `A`.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn compute_shape_vs_mesh_contact(
    pos_a: Vec3,
    rot_a: Quat,
    shape_a: ModelColliderShape,
    half_a: Vec3,
    mesh_a: Option<&PhysicsMeshCollider>,
    mesh_pos: Vec3,
    mesh_rot: Quat,
    mesh_collider: &PhysicsMeshCollider,
) -> Option<(Vec3, f32)> {
    let broad_r = half_a.length() + 0.1;
    // O(1) mesh-level bounding-sphere reject before iterating individual triangles.
    let mesh_world_center = mesh_pos + mesh_rot * mesh_collider.local_center;
    let max_sep = broad_r + mesh_collider.bounding_radius;
    if pos_a.distance_squared(mesh_world_center) > max_sep * max_sep {
        return None;
    }
    let mut best: Option<(Vec3, f32)> = None;

    for &[lv0, lv1, lv2] in &mesh_collider.triangles {
        let v0 = mesh_pos + mesh_rot * lv0;
        let v1 = mesh_pos + mesh_rot * lv1;
        let v2 = mesh_pos + mesh_rot * lv2;
        let t_min = v0.min(v1).min(v2) - Vec3::splat(broad_r);
        let t_max = v0.max(v1).max(v2) + Vec3::splat(broad_r);
        if pos_a.x < t_min.x
            || pos_a.x > t_max.x
            || pos_a.y < t_min.y
            || pos_a.y > t_max.y
            || pos_a.z < t_min.z
            || pos_a.z > t_max.z
        {
            continue;
        }
        let tri_n = (v1 - v0).cross(v2 - v0).normalize_or(Vec3::Y);
        let closest = closest_point_on_triangle(pos_a, v0, v1, v2);
        let diff = pos_a - closest;
        let dist = diff.length();
        let mut normal = if dist > 1e-5 { diff / dist } else { tri_n };
        if normal.dot(tri_n) < 0.0 && (pos_a - v0).dot(tri_n) >= -1e-3 {
            normal = tri_n;
        }
        let r_along = shape_support_extent_along(rot_a, shape_a, half_a, mesh_a, -normal);
        let pen = r_along - dist;
        if pen > 0.0 && best.is_none_or(|(_, bp)| pen > bp) {
            best = Some((normal, pen));
        }
    }
    best
}

#[allow(clippy::too_many_arguments)]
fn compute_contact(
    pos_a: Vec3,
    rot_a: Quat,
    shape_a: ModelColliderShape,
    half_a: Vec3,
    mesh_a: Option<&PhysicsMeshCollider>,
    other: &ColliderSnapshot,
) -> Option<(Vec3, f32)> {
    match (shape_a, other.shape) {
        (ModelColliderShape::Sphere, ModelColliderShape::Sphere) => {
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
            Some((normal, min_dist - dist))
        }
        (ModelColliderShape::Sphere, ModelColliderShape::Box) => {
            let r_a = half_a.x.max(half_a.y).max(half_a.z);
            compute_sphere_obb_contact(
                pos_a,
                r_a,
                other.position,
                other.rotation,
                other.half_extents,
            )
        }
        (ModelColliderShape::Box, ModelColliderShape::Sphere) => {
            let r_b = other
                .half_extents
                .x
                .max(other.half_extents.y)
                .max(other.half_extents.z);
            compute_sphere_obb_contact(other.position, r_b, pos_a, rot_a, half_a)
                .map(|(n, p)| (-n, p))
        }
        (ModelColliderShape::Capsule, ModelColliderShape::Box) => {
            let r_a = half_a.x.max(half_a.z);
            let hh_a = (half_a.y - r_a).max(0.0);
            let axis = rot_a * Vec3::Y;
            let mut best: Option<(Vec3, f32)> = None;
            for frac in [-1.0_f32, -0.5, 0.0, 0.5, 1.0] {
                let sample = pos_a + axis * (hh_a * frac);
                if let Some((n, p)) = compute_sphere_obb_contact(
                    sample,
                    r_a,
                    other.position,
                    other.rotation,
                    other.half_extents,
                ) && best.is_none_or(|(_, bp)| p > bp)
                {
                    best = Some((n, p));
                }
            }
            best
        }
        (ModelColliderShape::Box, ModelColliderShape::Capsule) => {
            let r_b = other.half_extents.x.max(other.half_extents.z);
            let hh_b = (other.half_extents.y - r_b).max(0.0);
            let axis = other.rotation * Vec3::Y;
            let mut best: Option<(Vec3, f32)> = None;
            for frac in [-1.0_f32, -0.5, 0.0, 0.5, 1.0] {
                let sample = other.position + axis * (hh_b * frac);
                if let Some((n, p)) = compute_sphere_obb_contact(sample, r_b, pos_a, rot_a, half_a)
                    && best.is_none_or(|(_, bp)| p > bp)
                {
                    best = Some((-n, p));
                }
            }
            best
        }
        (ModelColliderShape::Capsule, ModelColliderShape::Capsule) => {
            let upright_a = (rot_a * Vec3::Y).y.abs() > 0.999;
            let upright_b = (other.rotation * Vec3::Y).y.abs() > 0.999;
            if upright_a && upright_b {
                let r_a = half_a.x.max(half_a.z);
                let r_b = other.half_extents.x.max(other.half_extents.z);
                let hh_a = (half_a.y - r_a).max(0.0);
                let hh_b = (other.half_extents.y - r_b).max(0.0);
                let a_y = pos_a
                    .y
                    .clamp(other.position.y - hh_b, other.position.y + hh_b);
                let b_y = other.position.y.clamp(pos_a.y - hh_a, pos_a.y + hh_a);
                let p_a = Vec3::new(pos_a.x, a_y, pos_a.z);
                let p_b = Vec3::new(other.position.x, b_y, other.position.z);
                let delta = p_a - p_b;
                let dist_sq = delta.length_squared();
                let min_dist = r_a + r_b;
                if dist_sq >= min_dist * min_dist {
                    return None;
                }
                let dist = dist_sq.sqrt();
                let normal = if dist > 1e-5 { delta / dist } else { Vec3::Y };
                Some((normal, min_dist - dist))
            } else {
                compute_convex_gjk_epa(
                    pos_a,
                    rot_a,
                    shape_a,
                    half_a,
                    mesh_a,
                    other.position,
                    other.rotation,
                    other.shape,
                    other.half_extents,
                    other.mesh_collider.as_deref(),
                )
            }
        }
        (ModelColliderShape::Cylinder, ModelColliderShape::Cylinder) => {
            let upright_a = (rot_a * Vec3::Y).y.abs() > 0.999;
            let upright_b = (other.rotation * Vec3::Y).y.abs() > 0.999;
            if upright_a && upright_b {
                let r_a = half_a.x.max(half_a.z);
                let r_b = other.half_extents.x.max(other.half_extents.z);
                let dy = pos_a.y - other.position.y;
                let overlap_y = (half_a.y + other.half_extents.y) - dy.abs();
                if overlap_y <= 0.0 {
                    return None;
                }
                let dx = pos_a.x - other.position.x;
                let dz = pos_a.z - other.position.z;
                let dist_xz = (dx * dx + dz * dz).sqrt();
                let overlap_r = (r_a + r_b) - dist_xz;
                if overlap_r <= 0.0 {
                    return None;
                }
                if overlap_y <= overlap_r {
                    Some((
                        Vec3::new(0.0, if dy >= 0.0 { 1.0 } else { -1.0 }, 0.0),
                        overlap_y,
                    ))
                } else {
                    let normal = if dist_xz > 1e-5 {
                        Vec3::new(dx / dist_xz, 0.0, dz / dist_xz)
                    } else {
                        Vec3::X
                    };
                    Some((normal, overlap_r))
                }
            } else {
                compute_convex_gjk_epa(
                    pos_a,
                    rot_a,
                    shape_a,
                    half_a,
                    mesh_a,
                    other.position,
                    other.rotation,
                    other.shape,
                    other.half_extents,
                    other.mesh_collider.as_deref(),
                )
            }
        }
        (_, ModelColliderShape::Mesh) => {
            if let Some(mc) = other.mesh_collider.as_deref() {
                compute_shape_vs_mesh_contact(
                    pos_a,
                    rot_a,
                    shape_a,
                    half_a,
                    mesh_a,
                    other.position,
                    other.rotation,
                    mc,
                )
            } else {
                compute_obb_obb_sat(
                    pos_a,
                    rot_a,
                    half_a,
                    other.position,
                    other.rotation,
                    other.half_extents,
                )
            }
        }
        (ModelColliderShape::Mesh, _) => {
            if let Some(mc) = mesh_a {
                compute_shape_vs_mesh_contact(
                    other.position,
                    other.rotation,
                    other.shape,
                    other.half_extents,
                    other.mesh_collider.as_deref(),
                    pos_a,
                    rot_a,
                    mc,
                )
                .map(|(n, p)| (-n, p))
            } else {
                compute_obb_obb_sat(
                    pos_a,
                    rot_a,
                    half_a,
                    other.position,
                    other.rotation,
                    other.half_extents,
                )
            }
        }
        (ModelColliderShape::ConvexHull, _) | (_, ModelColliderShape::ConvexHull) => {
            compute_convex_gjk_epa(
                pos_a,
                rot_a,
                shape_a,
                half_a,
                mesh_a,
                other.position,
                other.rotation,
                other.shape,
                other.half_extents,
                other.mesh_collider.as_deref(),
            )
        }
        (ModelColliderShape::Box, ModelColliderShape::Box) => compute_obb_obb_sat(
            pos_a,
            rot_a,
            half_a,
            other.position,
            other.rotation,
            other.half_extents,
        ),
        _ => compute_convex_gjk_epa(
            pos_a,
            rot_a,
            shape_a,
            half_a,
            mesh_a,
            other.position,
            other.rotation,
            other.shape,
            other.half_extents,
            other.mesh_collider.as_deref(),
        ),
    }
}

/// Integrates gravity, ground support, and rigid-body collider contacts for [`ModelPhysicsBody`] entities.
pub fn step_model_rigid_bodies(
    time: Option<Res<Time>>,
    visual_registry: Option<Res<crate::registry::NodeVisualRegistry>>,
    meshes: Option<Res<Assets<Mesh>>>,
    child_meshes_q: Query<(&Mesh3d, Option<&GlobalTransform>), Without<ModelPhysicsBody>>,
    mut bodies_q: Query<(
        Entity,
        &mut ModelPhysicsBody,
        &mut Transform,
        Option<&Mesh3d>,
    )>,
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

    for (_, mut body, mut tf, own_mesh) in &mut bodies_q {
        if !body.bounds_synced_from_mesh
            && let Some(reg) = visual_registry.as_deref()
            && let Some(bounds) = reg.get_world_bounds(body.slot, &body.node_id)
        {
            let size = Vec3::from_array(bounds.size);
            if size.is_finite() && size.x > 0.01 && size.y > 0.01 && size.z > 0.01 {
                body.half_extents = (size * 0.5).max(Vec3::splat(0.05));
                body.bounds_synced_from_mesh = true;
            }
        }
        if matches!(
            body.shape,
            ModelColliderShape::ConvexHull | ModelColliderShape::Mesh
        ) && body.collider_mesh.is_none()
            && let Some(mesh_assets) = meshes.as_deref()
        {
            if let Some(m3d) = own_mesh
                && let Some(mesh) = mesh_assets.get(&m3d.0)
                && let Some(mc) = PhysicsMeshCollider::from_mesh(mesh, tf.scale)
            {
                body.collider_mesh = Some(Arc::new(mc));
            } else if let Some(reg) = visual_registry.as_deref()
                && let Some(rec) = reg.get(body.slot, &body.node_id)
            {
                for &child_e in &rec.child_entities {
                    if let Ok((m3d, cgt)) = child_meshes_q.get(child_e)
                        && let Some(mesh) = mesh_assets.get(&m3d.0)
                    {
                        let c_scale = cgt
                            .map(|g| g.to_scale_rotation_translation().0)
                            .unwrap_or(tf.scale);
                        if let Some(mc) = PhysicsMeshCollider::from_mesh(mesh, c_scale) {
                            body.collider_mesh = Some(Arc::new(mc));
                            break;
                        }
                    }
                }
            }
        }
        if body.pending_reset {
            body.reset_to_initial(&mut tf);
        }
    }

    let mut terrain_by_slot: HashMap<usize, Vec<crate::registry::TerrainHeightfieldCollider>> =
        HashMap::new();

    let mut snapshots: Vec<ColliderSnapshot> = Vec::with_capacity(bodies_q.iter().len());
    let mut any_active_dynamic = false;
    for (entity, body, tf, _) in &bodies_q {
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
            rotation: if paused && !body.disable_sync {
                tf.rotation
            } else {
                body.sim_rotation
            },
            mesh_collider: body.collider_mesh.clone(),
        });
    }
    if !any_active_dynamic {
        for (_, mut body, tf, _) in &mut bodies_q {
            if is_paused(&body)
                && !body.disable_sync
                && tf.translation.is_finite()
                && body.sim_position.distance_squared(tf.translation) > 1e-10
            {
                body.sim_position = tf.translation;
                body.sim_rotation = tf.rotation;
                body.linear_velocity = Vec3::ZERO;
                body.sleeping = false;
            }
        }
        return;
    }

    for (entity, mut body, mut tf, _) in &mut bodies_q {
        if is_paused(&body) {
            if !body.disable_sync
                && tf.translation.is_finite()
                && body.sim_position.distance_squared(tf.translation) > 1e-10
            {
                body.sim_position = tf.translation;
                body.sim_rotation = tf.rotation;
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

        // 1. Ground support: highest surface among default floor (`Y = 0.0`) and slot terrain heightfields.
        let mut ground_y = DEFAULT_FLOOR_Y;
        let mut ground_normal = Vec3::Y;
        if let Some(reg) = visual_registry.as_deref() {
            let terrains = terrain_by_slot
                .entry(body.slot)
                .or_insert_with(|| reg.slot_terrain_colliders_snapshot(body.slot));
            for terrain in terrains.iter() {
                if let Some((h, n)) =
                    terrain.sample_world_height_and_normal(next_pos.x, next_pos.z, false)
                    && h > ground_y
                {
                    let n_vec = Vec3::from_array(n);
                    ground_y = h;
                    ground_normal = if n_vec.is_finite() && n_vec.length_squared() > 1e-4 {
                        n_vec.normalize()
                    } else {
                        Vec3::Y
                    };
                }
            }
        }
        let body_bottom_extent = shape_support_extent_along(
            body.sim_rotation,
            body.shape,
            body.half_extents,
            body.collider_mesh.as_deref(),
            -Vec3::Y,
        );
        let floor_min_y = ground_y + body_bottom_extent;
        if next_pos.y < floor_min_y {
            next_pos.y = floor_min_y;
            let vn = body.linear_velocity.dot(ground_normal);
            if vn < 0.0 {
                let tangent_v = body.linear_velocity - ground_normal * vn;
                let bounce_v = if -vn > 0.35 {
                    -vn * body.restitution
                } else {
                    0.0
                };
                if bounce_v <= 1e-4 && ground_normal.y > 0.5 {
                    supported = true;
                }
                let tangent_damp = (1.0 - body.friction * 8.0 * dt).clamp(0.0, 1.0);
                body.linear_velocity = tangent_v * tangent_damp + ground_normal * bounce_v;
                let r_lever = -ground_normal * body_bottom_extent;
                let inertia = (body.mass * body.half_extents.length_squared()).max(0.25);
                let torque = r_lever.cross(tangent_v * (1.0 - tangent_damp) * body.mass);
                body.angular_velocity += torque / inertia;
            }
        }

        // 2. Pairwise contact resolution against same-slot static and dynamic colliders.
        for other in &snapshots {
            if other.entity == entity || other.slot != body.slot {
                continue;
            }
            let Some((normal, penetration)) = compute_contact(
                next_pos,
                body.sim_rotation,
                body.shape,
                body.half_extents,
                body.collider_mesh.as_deref(),
                other,
            ) else {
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
                let r_lever = -normal * body.effective_radius().max(0.1);
                let body_mass = body.mass;
                let inertia = (body_mass * body.half_extents.length_squared()).max(0.25);
                body.angular_velocity +=
                    r_lever.cross(tangent_v * (1.0 - tangent_scale) * body_mass) / inertia;
                if normal.y > 0.5 && bounce_v <= 1e-4 {
                    supported = true;
                }
            }
        }

        let ang_damp = (1.0 - 0.8 * dt).clamp(0.5, 1.0);
        body.angular_velocity *= ang_damp;
        body.sim_position = next_pos;
        let ang_speed = body.angular_velocity.length();
        if ang_speed > 1e-4 && body.angular_velocity.is_finite() {
            let delta_q = Quat::from_axis_angle(body.angular_velocity / ang_speed, ang_speed * dt);
            body.sim_rotation = (delta_q * body.sim_rotation).normalize();
        }
        if supported
            && body.linear_velocity.length_squared() < SLEEP_SPEED_SQ
            && body.angular_velocity.length_squared() < SLEEP_SPEED_SQ
        {
            body.linear_velocity = Vec3::ZERO;
            body.angular_velocity = Vec3::ZERO;
            body.sleeping = true;
        }

        if !body.disable_sync && next_pos.is_finite() {
            if tf.translation.distance_squared(next_pos) > 1e-10 {
                tf.translation = next_pos;
            }
            if body.sim_rotation.is_finite() {
                tf.rotation = body.sim_rotation;
            }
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

    #[test]
    fn collider_shapes_mesh_bounds_angular_velocity_and_terrain_floor_work() {
        assert_eq!(
            ModelColliderShape::from_prop_str("capsule"),
            ModelColliderShape::Capsule
        );
        assert_eq!(
            ModelColliderShape::from_prop_str("convexHull"),
            ModelColliderShape::ConvexHull
        );
        assert_eq!(
            ModelColliderShape::from_prop_str("mesh"),
            ModelColliderShape::Mesh
        );

        // Capsule vs Capsule contact check differs from plain empty space.
        let other = ColliderSnapshot {
            entity: Entity::PLACEHOLDER,
            slot: 0,
            dynamic: false,
            mass: 0.0,
            restitution: 0.0,
            friction: 0.5,
            shape: ModelColliderShape::Capsule,
            half_extents: Vec3::new(0.5, 1.5, 0.5),
            position: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            mesh_collider: None,
        };
        assert!(
            compute_contact(
                Vec3::new(0.6, 0.0, 0.0),
                Quat::IDENTITY,
                ModelColliderShape::Capsule,
                Vec3::new(0.5, 1.5, 0.5),
                None,
                &other
            )
            .is_some()
        );
        assert!(
            compute_contact(
                Vec3::new(1.5, 0.0, 0.0),
                Quat::IDENTITY,
                ModelColliderShape::Capsule,
                Vec3::new(0.5, 1.5, 0.5),
                None,
                &other
            )
            .is_none()
        );

        // ConvexHull applies inset relative to Box.
        let box_other = ColliderSnapshot {
            shape: ModelColliderShape::Box,
            half_extents: Vec3::splat(1.0),
            ..other
        };
        assert!(
            compute_contact(
                Vec3::new(1.95, 0.0, 0.0),
                Quat::IDENTITY,
                ModelColliderShape::Box,
                Vec3::splat(1.0),
                None,
                &box_other
            )
            .is_some()
        );
        assert!(
            compute_contact(
                Vec3::new(1.95, 0.0, 0.0),
                Quat::IDENTITY,
                ModelColliderShape::ConvexHull,
                Vec3::splat(1.0),
                None,
                &box_other
            )
            .is_none()
        );

        // Mesh world bounds sync + TerrainHeightfieldCollider floor support + angular_velocity reset.
        let mut app = App::new();
        let mut reg = crate::registry::NodeVisualRegistry::default();
        reg.set_world_bounds(
            0,
            "mesh-node",
            crate::registry::NodeWorldBounds {
                center: [0.0, 0.0, 0.0],
                size: [4.0, 2.0, 6.0],
            },
        );
        // Flat elevated terrain plane at Y = 5.0 covering [-20, 20] x [-20, 20].
        let positions = vec![
            [-20.0_f32, 5.0, -20.0],
            [20.0, 5.0, -20.0],
            [-20.0, 5.0, 20.0],
            [20.0, 5.0, 20.0],
        ];
        let collider = crate::registry::TerrainHeightfieldCollider::from_positions(
            "terrain-1".to_owned(),
            40.0,
            40.0,
            1,
            &positions,
            vec![false],
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("terrain collider");
        reg.set_terrain_collider(0, collider);
        app.insert_resource(reg);
        app.add_systems(PostUpdate, step_model_rigid_bodies);

        let node = TwinSceneNode {
            id: "mesh-node".to_owned(),
            physics: Some(TwinPhysicsConfig {
                enabled: true,
                dynamic: true,
                disable_sync: false,
                mass: 2.0,
                shape: "mesh".to_owned(),
            }),
            ..TwinSceneNode::default()
        };
        let mut body =
            parse_model_physics_body(0, &node, Vec3::new(0.0, 6.2, 0.0), Vec3::ONE, false)
                .expect("mesh body");
        body.linear_velocity = Vec3::new(2.0, -1.0, 0.0);
        let ent = app
            .world_mut()
            .spawn((body, Transform::from_xyz(0.0, 6.2, 0.0)))
            .id();

        for _ in 0..30 {
            app.update();
        }
        let mut body_after = app
            .world()
            .entity(ent)
            .get::<ModelPhysicsBody>()
            .expect("body")
            .clone();
        assert!(body_after.bounds_synced_from_mesh);
        assert!((body_after.half_extents - Vec3::new(2.0, 1.0, 3.0)).length() < 1e-4);
        assert!(
            body_after.sim_position.y >= 5.95,
            "body must rest on Y=5.0 terrain + 1.0 half_y, got {}",
            body_after.sim_position.y
        );
        assert!(body_after.angular_velocity.length() > 0.0 || !body_after.sleeping);
        let mut tf_copy = *app.world().entity(ent).get::<Transform>().expect("tf");
        body_after.reset_to_initial(&mut tf_copy);
        assert_eq!(body_after.angular_velocity, Vec3::ZERO);
    }

    #[test]
    fn def_twin_14_rotated_obb_sat_gjk_epa_convex_hull_and_sloped_mesh_contact() {
        // 1. Rotated 45-degree OBB vs OBB SAT separates cleanly at diagonal gap and detects overlap
        let rot45 = Quat::from_rotation_y(std::f32::consts::FRAC_PI_4);
        let half = Vec3::new(1.0, 1.0, 1.0);
        // Rotated unit box extends sqrt(2) ≈ 1.414 along X; centers 2.6 apart overlap, 3.0 apart do not.
        let hit_obb = compute_obb_obb_sat(
            Vec3::ZERO,
            rot45,
            half,
            Vec3::new(2.6, 0.0, 0.0),
            rot45,
            half,
        );
        assert!(
            hit_obb.is_some(),
            "45-deg rotated boxes at dx=2.6 must overlap (2*sqrt(2)≈2.828)"
        );
        let miss_obb = compute_obb_obb_sat(
            Vec3::ZERO,
            rot45,
            half,
            Vec3::new(3.0, 0.0, 0.0),
            rot45,
            half,
        );
        assert!(
            miss_obb.is_none(),
            "45-deg rotated boxes at dx=3.0 must be separated"
        );

        // 2. Triangle-level Mesh contact on sloped ramp produces accurate sloped normal
        let mut ramp_mesh = Mesh::new(
            bevy::mesh::PrimitiveTopology::TriangleList,
            bevy::asset::RenderAssetUsages::MAIN_WORLD,
        );
        // Sloped ramp from (x=-2,y=0) to (x=+2,y=2) across z in [-2, 2]
        ramp_mesh.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![
                [-2.0_f32, 0.0, -2.0],
                [2.0, 2.0, -2.0],
                [2.0, 2.0, 2.0],
                [-2.0, 0.0, 2.0],
            ],
        );
        ramp_mesh.insert_indices(bevy::mesh::Indices::U32(vec![0, 2, 1, 0, 3, 2]));
        let mesh_col = std::sync::Arc::new(
            PhysicsMeshCollider::from_mesh(&ramp_mesh, Vec3::ONE).expect("ramp mesh collider"),
        );

        let ramp = ColliderSnapshot {
            entity: Entity::from_bits(2),
            slot: 0,
            dynamic: false,
            mass: 0.0,
            restitution: 0.2,
            friction: 0.5,
            shape: ModelColliderShape::Mesh,
            position: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            half_extents: Vec3::new(2.0, 1.0, 2.0),
            mesh_collider: Some(mesh_col.clone()),
        };
        let (ramp_normal, ramp_pen) = compute_contact(
            Vec3::new(0.0, 1.4, 0.0),
            Quat::IDENTITY,
            ModelColliderShape::Sphere,
            Vec3::splat(0.6),
            None,
            &ramp,
        )
        .expect("sphere must hit sloped triangle mesh");
        // True ramp normal is (-1, 2, 0).normalize() => (-0.447, 0.894, 0)
        assert!(
            ramp_pen > 0.05 && ramp_normal.x < -0.3 && ramp_normal.y > 0.75,
            "triangle mesh contact normal must match ramp slope, got normal={ramp_normal:?} pen={ramp_pen}"
        );

        // 3. ConvexHull GJK+EPA contact using real 3D convex prism vertices
        let mut prism_mesh = Mesh::new(
            bevy::mesh::PrimitiveTopology::TriangleList,
            bevy::asset::RenderAssetUsages::MAIN_WORLD,
        );
        prism_mesh.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![
                [-1.0_f32, -1.0, -1.0],
                [1.0, -1.0, -1.0],
                [1.0, -1.0, 1.0],
                [-1.0, -1.0, 1.0],
                [0.0, 1.0, -0.5],
                [0.0, 1.0, 0.5],
            ],
        );
        prism_mesh.insert_indices(bevy::mesh::Indices::U32(vec![
            0, 1, 4, 1, 2, 5, 2, 3, 5, 3, 0, 4,
        ]));
        let prism_col = std::sync::Arc::new(
            PhysicsMeshCollider::from_mesh(&prism_mesh, Vec3::ONE).expect("prism collider"),
        );
        let hull_b = ColliderSnapshot {
            entity: Entity::from_bits(4),
            slot: 0,
            dynamic: false,
            mass: 0.0,
            restitution: 0.2,
            friction: 0.5,
            shape: ModelColliderShape::ConvexHull,
            position: Vec3::new(0.0, 0.0, 0.0),
            rotation: Quat::IDENTITY,
            half_extents: Vec3::splat(1.0),
            mesh_collider: Some(prism_col.clone()),
        };
        let gjk_hit = compute_contact(
            Vec3::new(0.2, 1.1, 0.0),
            Quat::from_rotation_y(0.4),
            ModelColliderShape::ConvexHull,
            Vec3::splat(1.0),
            Some(prism_col.as_ref()),
            &hull_b,
        );
        assert!(
            gjk_hit.is_some(),
            "overlapping 3D ConvexHull prisms must resolve via GJK+EPA"
        );
        let gjk_miss = compute_contact(
            Vec3::new(0.0, 3.0, 0.0),
            Quat::IDENTITY,
            ModelColliderShape::ConvexHull,
            Vec3::splat(1.0),
            Some(prism_col.as_ref()),
            &hull_b,
        );
        assert!(
            gjk_miss.is_none(),
            "separated 3D ConvexHull prisms must not report contact"
        );

        // 4. Rotated horizontal Capsule vs Sphere resolves via GJK+EPA (respects 90-deg Z rotation)
        let horiz_cap = ColliderSnapshot {
            entity: Entity::from_bits(5),
            slot: 0,
            dynamic: false,
            mass: 0.0,
            restitution: 0.2,
            friction: 0.5,
            shape: ModelColliderShape::Capsule,
            position: Vec3::ZERO,
            rotation: Quat::from_rotation_z(std::f32::consts::FRAC_PI_2),
            half_extents: Vec3::new(0.5, 2.0, 0.5),
            mesh_collider: None,
        };
        assert!(
            compute_contact(
                Vec3::new(1.8, 0.4, 0.0),
                Quat::IDENTITY,
                ModelColliderShape::Sphere,
                Vec3::splat(0.4),
                None,
                &horiz_cap,
            )
            .is_some(),
            "sphere near horizontal capsule tip at x=1.8 must collide"
        );
        assert!(
            compute_contact(
                Vec3::new(0.0, 1.8, 0.0),
                Quat::IDENTITY,
                ModelColliderShape::Sphere,
                Vec3::splat(0.4),
                None,
                &horiz_cap,
            )
            .is_none(),
            "sphere above horizontal capsule at y=1.8 must miss (capsule lies along X, not Y)"
        );

        // 5. Mesh collider broad-phase bounding sphere rejects distant bodies cleanly
        assert!(mesh_col.bounding_radius > 2.0);
        assert!(
            compute_contact(
                Vec3::new(50.0, 50.0, 50.0),
                Quat::IDENTITY,
                ModelColliderShape::Sphere,
                Vec3::splat(0.5),
                None,
                &ramp,
            )
            .is_none(),
            "distant sphere must be rejected by PhysicsMeshCollider broad-phase"
        );
    }
}
