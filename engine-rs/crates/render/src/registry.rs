//! Per-slot 3D node entity, material, bounds, and monomer visual registry.

use rustc_hash::FxHashMap;

use bevy::{
    pbr::StandardMaterial,
    platform::collections::{HashMap, hash_map::EntryRef},
    prelude::*,
};
use digitaltwin_scene::TwinCameraDef;

use crate::key_ref::SlotKeyRef;

/// Axis-aligned world bounds (`center`, `size`) resolved for a 3D scene node.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NodeWorldBounds {
    /// World-space bounding box center.
    pub center: [f32; 3],
    /// World-space bounding box full extents `[width, height, depth]`.
    pub size: [f32; 3],
}

/// Lightweight regular-grid heightfield collider cached per terrain entity for exact
/// 3D ray-vs-terrain picking and O(1) brush-footprint elevation sampling.
#[derive(Debug, Clone)]
pub struct TerrainHeightfieldCollider {
    /// Owning scene node ID.
    pub node_id: String,
    /// Local terrain X span in meters.
    pub width: f32,
    /// Local terrain Z span in meters.
    pub depth: f32,
    /// Grid column count (`subdivisions + 1`, `>= 2`).
    pub cols: usize,
    /// Grid row count (`subdivisions + 1`, `>= 2`).
    pub rows: usize,
    /// Minimum local Y elevation across grid vertices.
    pub min_y: f32,
    /// Maximum local Y elevation across grid vertices.
    pub max_y: f32,
    /// Row-major local Y elevations (`cols * rows`).
    pub heights: Vec<f32>,
    /// Optional row-major quad hole mask (`(cols - 1) * (rows - 1)`); empty when no holes exist.
    pub hole_cells: Vec<bool>,
    /// World-space affine transform of the terrain entity.
    pub world_affine: bevy::math::Affine3A,
    /// Precomputed inverse of `world_affine`.
    pub inv_world_affine: bevy::math::Affine3A,
}

#[inline]
fn ray_aabb_slab_interval(ro: Vec3, rd: Vec3, min: Vec3, max: Vec3) -> Option<(f32, f32)> {
    let mut t_min = f32::NEG_INFINITY;
    let mut t_max = f32::INFINITY;
    for axis in 0..3 {
        let o = ro[axis];
        let d = rd[axis];
        let bmin = min[axis];
        let bmax = max[axis];
        if d.abs() < 1e-8 {
            if o < bmin || o > bmax {
                return None;
            }
        } else {
            let inv = 1.0 / d;
            let mut t0 = (bmin - o) * inv;
            let mut t1 = (bmax - o) * inv;
            if t0 > t1 {
                std::mem::swap(&mut t0, &mut t1);
            }
            t_min = t_min.max(t0);
            t_max = t_max.min(t1);
            if t_min > t_max {
                return None;
            }
        }
    }
    if t_max < 0.0 {
        return None;
    }
    Some((t_min.max(0.0), t_max))
}

#[inline]
fn ray_triangle_intersect_double_sided(
    ro: Vec3,
    rd: Vec3,
    v0: Vec3,
    v1: Vec3,
    v2: Vec3,
) -> Option<f32> {
    let e1 = v1 - v0;
    let e2 = v2 - v0;
    let p = rd.cross(e2);
    let det = e1.dot(p);
    if !det.is_finite() || det.abs() < 1e-8 {
        return None;
    }
    let inv_det = 1.0 / det;
    let tvec = ro - v0;
    let u = tvec.dot(p) * inv_det;
    if !(-1e-4..=1.0 + 1e-4).contains(&u) {
        return None;
    }
    let q = tvec.cross(e1);
    let v = rd.dot(q) * inv_det;
    if v < -1e-4 || u + v > 1.0 + 1e-4 {
        return None;
    }
    let t = e2.dot(q) * inv_det;
    (t.is_finite() && t >= 0.0).then_some(t)
}

/// Accumulates a single editor click across the visible meshes of a model.
/// Vertex and index buffers stay in Bevy and are only read when requested.
#[derive(Default)]
pub struct ModelRaycast {
    tested: bool,
    nearest: Option<f32>,
}

impl ModelRaycast {
    /// Intersects indexed triangle geometry in local space. Not normalizing the
    /// transformed direction keeps distances comparable under non-uniform scales.
    pub fn test(
        &mut self,
        mesh: &Mesh,
        world: &GlobalTransform,
        origin: [f32; 3],
        direction: [f32; 3],
    ) {
        use bevy::camera::primitives::MeshAabb;

        let Ok(triangles) = mesh.triangles() else {
            return;
        };
        let transform = world.affine();
        if transform.matrix3.determinant().abs() < f32::MIN_POSITIVE {
            return;
        }
        let inverse = transform.inverse();
        let ro = inverse.transform_point3(Vec3::from(origin));
        let rd = inverse.transform_vector3(Vec3::from(direction));
        if !ro.is_finite() || !rd.is_finite() {
            return;
        }
        self.tested = true;
        if let Some(bounds) = mesh.get_aabb() {
            let center = Vec3::from(bounds.center);
            let ext = Vec3::from(bounds.half_extents);
            let Some((near, _)) = ray_aabb_slab_interval(ro, rd, center - ext, center + ext) else {
                return;
            };
            if self.nearest.is_some_and(|t| t < near) {
                return;
            }
        }
        for triangle in triangles {
            let [a, b, c] = triangle.vertices;
            if let Some(t) = ray_triangle_intersect_double_sided(ro, rd, a, b, c)
                && self.nearest.is_none_or(|best| t < best)
            {
                self.nearest = Some(t);
            }
        }
    }

    /// Unloaded or GPU-only models retain their existing bounds-based picking.
    /// A ray through a gap between loaded meshes must not hit the overall bounds.
    #[must_use]
    pub fn distance_or_bounds(&self, bounds_distance: f32) -> Option<f32> {
        if self.tested {
            self.nearest
        } else {
            Some(bounds_distance)
        }
    }
}

impl TerrainHeightfieldCollider {
    /// Builds a [`TerrainHeightfieldCollider`] from mesh vertex positions and an optional quad hole mask.
    #[must_use]
    pub fn from_positions(
        node_id: String,
        width: f32,
        depth: f32,
        subdivisions: u32,
        positions: &[[f32; 3]],
        hole_cells: Vec<bool>,
        world_affine: bevy::math::Affine3A,
    ) -> Option<Self> {
        let det = world_affine.matrix3.determinant();
        if !det.is_finite() || det.abs() < 1e-18 {
            return None;
        }
        let hinted_cols = (subdivisions.max(1) as usize).saturating_add(1);
        let cols = if hinted_cols >= 2 && hinted_cols.saturating_mul(hinted_cols) == positions.len()
        {
            hinted_cols
        } else {
            let root = positions.len().isqrt();
            if root >= 2 && root.saturating_mul(root) == positions.len() {
                root
            } else {
                return None;
            }
        };
        let rows = cols;
        let w = if width.is_finite() {
            width.abs().max(1.0)
        } else {
            return None;
        };
        let d = if depth.is_finite() {
            depth.abs().max(1.0)
        } else {
            return None;
        };
        let mut min_y = f32::INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        let mut heights = Vec::with_capacity(positions.len());
        for p in positions {
            let y = if p[1].is_finite() { p[1] } else { 0.0 };
            min_y = min_y.min(y);
            max_y = max_y.max(y);
            heights.push(y);
        }
        if !min_y.is_finite() || !max_y.is_finite() {
            min_y = 0.0;
            max_y = 0.0;
        }
        let expected_cells = (cols - 1).saturating_mul(rows - 1);
        let sanitized_holes = if hole_cells.len() == expected_cells && hole_cells.iter().any(|&h| h)
        {
            hole_cells
        } else {
            Vec::new()
        };
        Some(Self {
            node_id,
            width: w,
            depth: d,
            cols,
            rows,
            min_y,
            max_y,
            heights,
            hole_cells: sanitized_holes,
            world_affine,
            inv_world_affine: world_affine.inverse(),
        })
    }

    #[inline]
    fn is_hole_cell(&self, c: usize, r: usize) -> bool {
        if self.hole_cells.is_empty() {
            return false;
        }
        let segs = self.cols - 1;
        self.hole_cells.get(r * segs + c).copied().unwrap_or(false)
    }

    #[inline]
    fn test_cell_triangles(&self, c: usize, r: usize, ro: Vec3, rd: Vec3) -> Option<f32> {
        let segs = self.cols - 1;
        let step_x = self.width / segs as f32;
        let step_z = self.depth / segs as f32;
        let x0 = -0.5 * self.width + c as f32 * step_x;
        let x1 = x0 + step_x;
        let z0 = -0.5 * self.depth + r as f32 * step_z;
        let z1 = z0 + step_z;
        let i0 = r * self.cols + c;
        let i1 = i0 + 1;
        let i2 = (r + 1) * self.cols + c;
        let i3 = i2 + 1;
        let p00 = Vec3::new(x0, self.heights[i0], z0);
        let p10 = Vec3::new(x1, self.heights[i1], z0);
        let p01 = Vec3::new(x0, self.heights[i2], z1);
        let p11 = Vec3::new(x1, self.heights[i3], z1);

        let t0 = ray_triangle_intersect_double_sided(ro, rd, p00, p01, p10);
        let t1 = ray_triangle_intersect_double_sided(ro, rd, p10, p01, p11);
        match (t0, t1) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) | (None, Some(a)) => Some(a),
            (None, None) => None,
        }
    }

    /// Exact 2D DDA + Möller-Trumbore ray-vs-heightfield surface intersection.
    ///
    /// Returns `(world_hit_point, world_distance)` for the closest hit along `(ray_origin, ray_dir)`.
    /// When `include_holes` is `false`, carved hole cells are skipped so rays pass through openings.
    #[must_use]
    pub fn raycast(
        &self,
        ray_origin: [f32; 3],
        ray_dir: [f32; 3],
        include_holes: bool,
    ) -> Option<([f32; 3], f32)> {
        let world_ro = Vec3::from_array(ray_origin);
        let world_rd = Vec3::from_array(ray_dir);
        if !world_ro.is_finite() || !world_rd.is_finite() || world_rd.length_squared() < 1e-10 {
            return None;
        }
        let ro = self.inv_world_affine.transform_point3(world_ro);
        let rd_raw = self.inv_world_affine.transform_vector3(world_rd);
        let rd_len = rd_raw.length();
        if !ro.is_finite() || !rd_len.is_finite() || rd_len < 1e-8 {
            return None;
        }
        let rd = rd_raw / rd_len;

        let half_w = 0.5 * self.width;
        let half_d = 0.5 * self.depth;
        let (t_enter, t_exit) = ray_aabb_slab_interval(
            ro,
            rd,
            Vec3::new(-half_w - 1e-3, self.min_y - 0.05, -half_d - 1e-3),
            Vec3::new(half_w + 1e-3, self.max_y + 0.05, half_d + 1e-3),
        )?;

        let segs = self.cols - 1;
        let segs_i = segs as isize;
        let step_x = self.width / segs as f32;
        let step_z = self.depth / segs as f32;
        let p_enter = ro + rd * t_enter;
        let gx = ((p_enter.x / self.width) + 0.5) * segs as f32;
        let gz = ((p_enter.z / self.depth) + 0.5) * segs as f32;
        let mut c = (gx.floor() as isize).clamp(0, segs_i - 1);
        let mut r = (gz.floor() as isize).clamp(0, segs_i - 1);

        let finalize_hit = |t_local: f32| -> Option<([f32; 3], f32)> {
            let local_hit = ro + rd * t_local;
            let world_hit = self.world_affine.transform_point3(local_hit);
            if !world_hit.is_finite() {
                return None;
            }
            let dist = (world_hit - world_ro).length();
            dist.is_finite().then_some((world_hit.to_array(), dist))
        };

        // Nearly vertical ray: single cell test in O(1).
        if rd.x.abs() < 1e-6 && rd.z.abs() < 1e-6 {
            let cu = c as usize;
            let ru = r as usize;
            if !include_holes && self.is_hole_cell(cu, ru) {
                return None;
            }
            return self
                .test_cell_triangles(cu, ru, ro, rd)
                .and_then(finalize_hit);
        }

        let step_c: isize = if rd.x > 1e-7 {
            1
        } else if rd.x < -1e-7 {
            -1
        } else {
            0
        };
        let step_r: isize = if rd.z > 1e-7 {
            1
        } else if rd.z < -1e-7 {
            -1
        } else {
            0
        };
        let t_delta_x = if step_c != 0 {
            (step_x / rd.x).abs()
        } else {
            f32::INFINITY
        };
        let t_delta_z = if step_r != 0 {
            (step_z / rd.z).abs()
        } else {
            f32::INFINITY
        };
        let next_x = -half_w + (c + if step_c > 0 { 1 } else { 0 }) as f32 * step_x;
        let next_z = -half_d + (r + if step_r > 0 { 1 } else { 0 }) as f32 * step_z;
        let mut t_max_x = if step_c != 0 {
            (next_x - ro.x) / rd.x
        } else {
            f32::INFINITY
        };
        let mut t_max_z = if step_r != 0 {
            (next_z - ro.z) / rd.z
        } else {
            f32::INFINITY
        };

        let mut t_curr = t_enter;
        let max_steps = segs.saturating_mul(2).saturating_add(4);
        for _ in 0..max_steps {
            let cu = c as usize;
            let ru = r as usize;
            let t_cell_exit = t_max_x.min(t_max_z).min(t_exit);

            if include_holes || !self.is_hole_cell(cu, ru) {
                let i0 = ru * self.cols + cu;
                let i2 = (ru + 1) * self.cols + cu;
                let h00 = self.heights[i0];
                let h10 = self.heights[i0 + 1];
                let h01 = self.heights[i2];
                let h11 = self.heights[i2 + 1];
                let cell_min_y = h00.min(h10).min(h01).min(h11);
                let cell_max_y = h00.max(h10).max(h01).max(h11);
                let ry0 = ro.y + rd.y * t_curr;
                let ry1 = ro.y + rd.y * t_cell_exit;
                if ry0.min(ry1) <= cell_max_y + 1e-2
                    && ry0.max(ry1) >= cell_min_y - 1e-2
                    && let Some(t_hit) = self.test_cell_triangles(cu, ru, ro, rd)
                {
                    return finalize_hit(t_hit);
                }
            }

            t_curr = t_cell_exit;
            if t_curr > t_exit + 1e-4 {
                break;
            }
            if t_max_x < t_max_z {
                c += step_c;
                t_max_x += t_delta_x;
            } else {
                r += step_r;
                t_max_z += t_delta_z;
            }
            if c < 0 || c >= segs_i || r < 0 || r >= segs_i {
                break;
            }
        }
        None
    }

    /// Updates this collider's world transform in place (e.g. when a parent `TransformGroup` moves
    /// on the zero-despawn fast path). Returns `false` if `world_affine` is singular/non-finite.
    pub fn set_world_affine(&mut self, world_affine: bevy::math::Affine3A) -> bool {
        let det = world_affine.matrix3.determinant();
        if !det.is_finite() || det.abs() < 1e-18 {
            return false;
        }
        self.world_affine = world_affine;
        self.inv_world_affine = world_affine.inverse();
        true
    }

    /// Samples exact triangle-plane world Y elevation at `(wx, wz)`.
    /// Uses O(1) direct grid indexing for non-tilted terrains (translated, yaw-rotated, scaled)
    /// and exact vertical raycasting for pitch/roll-tilted terrains.
    /// Returns `None` outside terrain bounds or inside a hole cell when `include_holes == false`.
    #[must_use]
    pub fn sample_world_height(&self, wx: f32, wz: f32, include_holes: bool) -> Option<f32> {
        self.sample_world_height_and_normal(wx, wz, include_holes)
            .map(|(wy, _)| wy)
    }

    /// Samples exact triangle-plane world Y elevation and outward unit surface normal `[nx, ny, nz]`
    /// (`ny >= 0.0`) at `(wx, wz)` so steep-slope (`>75°`) brush halos can offset along the true
    /// surface normal without clipping into cliff faces.
    #[must_use]
    pub fn sample_world_height_and_normal(
        &self,
        wx: f32,
        wz: f32,
        include_holes: bool,
    ) -> Option<(f32, [f32; 3])> {
        if !wx.is_finite() || !wz.is_finite() {
            return None;
        }
        let segs = self.cols.saturating_sub(1);
        if segs == 0 {
            return None;
        }
        let y_axis = self.world_affine.matrix3.y_axis;
        let is_tilted = y_axis.x.abs() > 1e-4 || y_axis.z.abs() > 1e-4;
        if is_tilted {
            let half_w = 0.5 * self.width;
            let half_d = 0.5 * self.depth;
            let mut max_world_y = f32::NEG_INFINITY;
            for sx in [-half_w, half_w] {
                for sy in [self.min_y, self.max_y] {
                    for sz in [-half_d, half_d] {
                        let wy = self.world_affine.transform_point3(Vec3::new(sx, sy, sz)).y;
                        if wy.is_finite() {
                            max_world_y = max_world_y.max(wy);
                        }
                    }
                }
            }
            if !max_world_y.is_finite() {
                return None;
            }
            let ray_y = max_world_y + 10.0;
            let hit_y = self
                .raycast([wx, ray_y, wz], [0.0, -1.0, 0.0], include_holes)
                .map(|(hit, _)| hit[1])?;
            let eps = (self.width.min(self.depth) / (segs as f32) * 0.25).clamp(0.05, 1.0);
            let sample_tilted_y = |qx: f32, qz: f32| {
                self.raycast([qx, ray_y, qz], [0.0, -1.0, 0.0], include_holes)
                    .map(|(h, _)| h[1])
            };
            let dh_dx = match (sample_tilted_y(wx - eps, wz), sample_tilted_y(wx + eps, wz)) {
                (Some(yl), Some(yr)) => (yr - yl) / (2.0 * eps),
                (None, Some(yr)) => (yr - hit_y) / eps,
                (Some(yl), None) => (hit_y - yl) / eps,
                (None, None) => 0.0,
            };
            let dh_dz = match (sample_tilted_y(wx, wz - eps), sample_tilted_y(wx, wz + eps)) {
                (Some(yd), Some(yu)) => (yu - yd) / (2.0 * eps),
                (None, Some(yu)) => (yu - hit_y) / eps,
                (Some(yd), None) => (hit_y - yd) / eps,
                (None, None) => 0.0,
            };
            let mut n = Vec3::new(-dh_dx, 1.0, -dh_dz).normalize_or_zero();
            if !n.is_finite() || n.length_squared() < 0.25 {
                n = Vec3::Y;
            }
            return Some((hit_y, n.to_array()));
        }

        let ray_origin = self
            .inv_world_affine
            .transform_point3(Vec3::new(wx, 0.0, wz));
        let ray_dir = self.inv_world_affine.transform_vector3(Vec3::Y);
        if !ray_origin.is_finite() || !ray_dir.is_finite() || ray_dir.y.abs() < 1e-6 {
            return None;
        }
        let t = -ray_origin.y / ray_dir.y;
        let lx = ray_origin.x + t * ray_dir.x;
        let lz = ray_origin.z + t * ray_dir.z;

        let u = lx / self.width + 0.5;
        let v = lz / self.depth + 0.5;
        if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
            return None;
        }
        let gx = (u * segs as f32).clamp(0.0, segs as f32);
        let gz = (v * segs as f32).clamp(0.0, segs as f32);
        let c0 = (gx.floor() as usize).min(segs.saturating_sub(1));
        let r0 = (gz.floor() as usize).min(segs.saturating_sub(1));
        if !include_holes && self.is_hole_cell(c0, r0) {
            return None;
        }
        let fx = (gx - c0 as f32).clamp(0.0, 1.0);
        let fz = (gz - r0 as f32).clamp(0.0, 1.0);
        let i0 = r0 * self.cols + c0;
        let i2 = (r0 + 1) * self.cols + c0;
        let y00 = self.heights[i0];
        let y10 = self.heights[i0 + 1];
        let y01 = self.heights[i2];
        let y11 = self.heights[i2 + 1];
        let dx = (self.width / segs as f32).max(1e-5);
        let dz = (self.depth / segs as f32).max(1e-5);
        // Exact triangle-plane interpolation and outward normal matching `into_built_mesh` diagonal `(i1, i2)`.
        let (local_y, local_n) = if fx + fz <= 1.0 {
            (
                y00 + (y10 - y00) * fx + (y01 - y00) * fz,
                Vec3::new(-(y10 - y00) * dz, dx * dz, -(y01 - y00) * dx),
            )
        } else {
            (
                y11 + (y01 - y11) * (1.0 - fx) + (y10 - y11) * (1.0 - fz),
                Vec3::new(-(y11 - y01) * dz, dx * dz, -(y11 - y10) * dx),
            )
        };
        let world_hit = self
            .world_affine
            .transform_point3(Vec3::new(lx, local_y, lz));
        if !world_hit.y.is_finite() {
            return None;
        }
        let mut world_n = (self.inv_world_affine.matrix3.transpose() * local_n).normalize_or_zero();
        if !world_n.is_finite() || world_n.length_squared() < 0.25 {
            world_n = Vec3::Y;
        } else if world_n.y < 0.0 {
            world_n = -world_n;
        }
        Some((world_hit.y, world_n.to_array()))
    }
}

/// Live selection/hover highlight configuration resolved for one `(slot, node_id)`.
#[derive(Debug, Clone, PartialEq)]
pub struct NodeHighlightMeta {
    /// Optional paired 2D/3D layer ID (`sourceLayerId`) that also selects or hovers this node.
    pub source_layer_id: Option<String>,
    /// Non-role-folder ancestor group/model IDs (empty when inherited highlight is suppressed).
    pub ancestor_ids: Vec<String>,
    /// Whether selection/hover highlight is allowed in `RenderMode::Editor`.
    pub editor_allow_highlight: bool,
    /// Whether selection/hover highlight is enabled in Preview/Published runtime (`highlightOnPick`).
    pub runtime_allow_highlight: bool,
    /// Node's own custom highlight linear RGBA (`w = 1.0` when configured, else `Vec4::ZERO`).
    pub own_highlight_color: Vec4,
    /// Inherited ancestor custom highlight linear RGBA (`w = 1.0` when configured, else `Vec4::ZERO`).
    pub inherited_highlight_color: Vec4,
}

impl Default for NodeHighlightMeta {
    fn default() -> Self {
        Self {
            source_layer_id: None,
            ancestor_ids: Vec::new(),
            editor_allow_highlight: true,
            runtime_allow_highlight: false,
            own_highlight_color: Vec4::ZERO,
            inherited_highlight_color: Vec4::ZERO,
        }
    }
}

/// Visual bookkeeping record for one `(slot, node_id)` in [`NodeVisualRegistry`].
#[derive(Debug, Clone, Default)]
pub struct NodeVisualRecord {
    /// Primary Bevy entity spawned for this node (used as `ChildOf` parent for descendants).
    pub root_entity: Option<Entity>,
    /// Merged [`StaticBatchChunk`](crate::models::StaticBatchChunk) entity owning this node when auto-batched.
    pub static_batch_chunk: Option<Entity>,
    /// Secondary/child entities spawned by subsystems for this node.
    pub child_entities: Vec<Entity>,
    /// Resolved `StandardMaterial` handles owned by this node.
    pub material_handles: Vec<Handle<StandardMaterial>>,
    /// Stored resolved world-space AABB used for raycasting, distance triggers, and frustum triggers.
    pub world_bounds: Option<NodeWorldBounds>,
    /// Registered 3D Tiles / GIS monomer IDs associated with this node.
    pub monomer_ids: Vec<String>,
    /// Cached per-node highlight policy & ancestor group chain for zero-respawn 60fps highlight sync.
    pub highlight_meta: Option<NodeHighlightMeta>,
}

/// Target local transform for zero-rebuild 60fps in-place node state transitions (e.g., openable doors).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NodeTransformTarget {
    /// Target local translation.
    pub translation: Vec3,
    /// Target local rotation quaternion.
    pub rotation: Quat,
    /// Target local scale.
    pub scale: Vec3,
    /// Transition duration in seconds (`> 0`).
    pub duration_sec: f32,
}

/// Per-slot active selection/hover snapshot synchronized every frame from [`TwinSurfaceState`],
/// enabling zero-rebuild 60fps in-place region lift animations and luminous highlight updates.
#[derive(Debug, Clone, Default)]
pub struct SlotInteractionSnapshot {
    /// Currently selected layer/node IDs in the active 3D view.
    pub selected_ids: Vec<String>,
    /// Currently hovered layer/node ID in the active 3D view.
    pub hovered_id: Option<String>,
    /// Whether the slot is currently in `RenderMode::Editor`.
    pub is_editor: bool,
}

/// Preserved shallow-water heightfield state across non-reset scene respawns (e.g. pause or material edits).
#[derive(Debug, Clone)]
pub struct ShallowWaterSnapshot {
    /// Monotonic reset revision (`resetTick`) when this snapshot was captured.
    pub reset_tick: i64,
    /// Grid column count (`nx`).
    pub nx: usize,
    /// Grid row count (`nz`).
    pub nz: usize,
    /// Basin width in meters (`sim_width`).
    pub sim_width: f32,
    /// Basin length in meters (`sim_length`).
    pub sim_length: f32,
    /// Water column depth per cell.
    pub height: Vec<f32>,
    /// Captured bed/obstacle elevation per cell.
    pub bed_height: Vec<f32>,
    /// X velocity per cell.
    pub vel_x: Vec<f32>,
    /// Z velocity per cell.
    pub vel_z: Vec<f32>,
    /// Dynamic foam per cell.
    pub foam: Vec<f32>,
    /// Cumulative simulation step count (`更新次数`).
    pub update_count: u64,
    /// Last step count already emitted to JS over `DTEV`.
    pub last_reported_update_count: u64,
}

/// Maps `(slot, node_id)` <-> Bevy `Entity`, material handles, world bounds, and monomer IDs.
#[derive(Resource, Default)]
pub struct NodeVisualRegistry {
    records: HashMap<usize, HashMap<String, NodeVisualRecord>>,
    entity_to_node: HashMap<Entity, (usize, String)>,
    slot_cameras: HashMap<usize, (Option<String>, Vec<TwinCameraDef>)>,
    slot_interactions: HashMap<usize, SlotInteractionSnapshot>,
    slot_gis_configs: HashMap<usize, crate::gis::GisLayerConfig>,
    slot_transform_targets: HashMap<usize, HashMap<String, NodeTransformTarget>>,
    live_node_poses: HashMap<(usize, String), ([f32; 3], f32)>,
    live_camera_poses: HashMap<(usize, String), ([f32; 3], [f32; 3])>,
    live_poses_revisions: HashMap<usize, u64>,
    shallow_water_snapshots: HashMap<(usize, String), ShallowWaterSnapshot>,
    terrain_colliders: HashMap<(usize, String), TerrainHeightfieldCollider>,
    terrain_collider_revisions: HashMap<usize, u64>,
    bounds_revisions: HashMap<usize, u64>,
}

#[inline]
fn bump_non_zero(slot_map: &mut HashMap<usize, u64>, slot: usize) {
    let entry = slot_map.entry(slot).or_insert(0);
    *entry = entry.wrapping_add(1).max(1);
}

#[inline]
fn is_sub_item_key(key: &str, node_id: &str) -> bool {
    key.strip_prefix(node_id)
        .is_some_and(|rest| rest.starts_with("::"))
}

impl NodeVisualRegistry {
    /// Clears all node records and reverse entity mappings belonging to `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        if let Some(slot_records) = self.records.remove(&slot)
            && slot_records.values().any(|rec| rec.world_bounds.is_some())
        {
            bump_non_zero(&mut self.bounds_revisions, slot);
        }
        self.entity_to_node.retain(|_, (s, _)| *s != slot);
        self.slot_cameras.remove(&slot);
        let prev_node_poses = self.live_node_poses.len();
        self.live_node_poses.retain(|(s, _), _| *s != slot);
        let prev_cam_poses = self.live_camera_poses.len();
        self.live_camera_poses.retain(|(s, _), _| *s != slot);
        if self.live_node_poses.len() != prev_node_poses
            || self.live_camera_poses.len() != prev_cam_poses
        {
            bump_non_zero(&mut self.live_poses_revisions, slot);
        }
        let prev_len = self.terrain_colliders.len();
        self.terrain_colliders.retain(|(s, _), _| *s != slot);
        if self.terrain_colliders.len() != prev_len {
            bump_non_zero(&mut self.terrain_collider_revisions, slot);
        }
    }

    /// Removes a single node's records, marker sub-item bounds (`node_id::*`),
    /// reverse entity mappings, live pose, and terrain collider for `(slot, node_id)`.
    pub fn remove_node(&mut self, slot: usize, node_id: &str) {
        let mut removed_bounds = false;
        if let Some(slot_records) = self.records.get_mut(&slot) {
            if let Some(rec) = slot_records.remove(node_id) {
                if let Some(root) = rec.root_entity {
                    self.entity_to_node.remove(&root);
                }
                for child in rec.child_entities {
                    self.entity_to_node.remove(&child);
                }
                if rec.world_bounds.is_some() {
                    removed_bounds = true;
                }
            }
            slot_records.retain(|id, rec| {
                if is_sub_item_key(id, node_id) {
                    if let Some(root) = rec.root_entity {
                        self.entity_to_node.remove(&root);
                    }
                    for child in &rec.child_entities {
                        self.entity_to_node.remove(child);
                    }
                    if rec.world_bounds.is_some() {
                        removed_bounds = true;
                    }
                    false
                } else {
                    true
                }
            });
            if slot_records.is_empty() {
                self.records.remove(&slot);
            }
        }
        if removed_bounds {
            bump_non_zero(&mut self.bounds_revisions, slot);
        }
        let mut removed_poses = self
            .live_node_poses
            .remove(&SlotKeyRef(slot, node_id))
            .is_some();
        self.live_node_poses.retain(|(s, id), _| {
            if *s == slot && is_sub_item_key(id, node_id) {
                removed_poses = true;
                false
            } else {
                true
            }
        });
        if removed_poses {
            bump_non_zero(&mut self.live_poses_revisions, slot);
        }
        if self
            .terrain_colliders
            .remove(&SlotKeyRef(slot, node_id))
            .is_some()
        {
            bump_non_zero(&mut self.terrain_collider_revisions, slot);
        }
    }

    /// Returns the monotonic world-bounds revision for `slot` (`0` if unchanged/empty).
    #[must_use]
    pub fn bounds_revision(&self, slot: usize) -> u64 {
        self.bounds_revisions.get(&slot).copied().unwrap_or(0)
    }

    /// Returns the monotonic live-poses revision for `slot` (`0` if unchanged/empty).
    #[must_use]
    pub fn live_poses_revision(&self, slot: usize) -> u64 {
        self.live_poses_revisions.get(&slot).copied().unwrap_or(0)
    }

    /// Stores or updates a [`TerrainHeightfieldCollider`] for `(slot, collider.node_id)` and bumps
    /// the per-slot terrain collider revision for lazy surface synchronization.
    pub fn set_terrain_collider(&mut self, slot: usize, collider: TerrainHeightfieldCollider) {
        if let Some(existing) = self
            .terrain_colliders
            .get_mut(&SlotKeyRef(slot, &collider.node_id))
        {
            *existing = collider;
        } else {
            let key = (slot, collider.node_id.clone());
            self.terrain_colliders.insert(key, collider);
        }
        bump_non_zero(&mut self.terrain_collider_revisions, slot);
    }

    /// Updates the cached [`TerrainHeightfieldCollider`]'s world transform for `(slot, node_id)`
    /// in place when a terrain or its ancestor `TransformGroup` moves without respawning.
    pub fn update_terrain_collider_transform(
        &mut self,
        slot: usize,
        node_id: &str,
        world_affine: bevy::math::Affine3A,
    ) -> bool {
        let Some(collider) = self.terrain_colliders.get_mut(&SlotKeyRef(slot, node_id)) else {
            return false;
        };
        if !collider.set_world_affine(world_affine) {
            return false;
        }
        bump_non_zero(&mut self.terrain_collider_revisions, slot);
        true
    }

    /// Returns the monotonic terrain collider revision for `slot` (`0` if none registered).
    #[must_use]
    pub fn terrain_collider_revision(&self, slot: usize) -> u64 {
        self.terrain_collider_revisions
            .get(&slot)
            .copied()
            .unwrap_or(0)
    }

    /// Snapshots all active [`TerrainHeightfieldCollider`]s belonging to `slot`.
    #[must_use]
    pub fn slot_terrain_colliders_snapshot(&self, slot: usize) -> Vec<TerrainHeightfieldCollider> {
        let mut out: Vec<TerrainHeightfieldCollider> = self
            .terrain_colliders
            .iter()
            .filter(|((s, _), _)| *s == slot)
            .map(|(_, collider)| collider.clone())
            .collect();
        out.sort_by(|a, b| a.node_id.cmp(&b.node_id));
        out
    }

    /// Returns a preserved [`ShallowWaterSnapshot`] for `(slot, node_id)`, if any.
    #[must_use]
    pub fn get_shallow_water_snapshot(
        &self,
        slot: usize,
        node_id: &str,
    ) -> Option<&ShallowWaterSnapshot> {
        self.shallow_water_snapshots.get(&SlotKeyRef(slot, node_id))
    }

    /// Saves or updates the live [`ShallowWaterSnapshot`] for `(slot, node_id)`.
    pub fn set_shallow_water_snapshot(
        &mut self,
        slot: usize,
        node_id: &str,
        snapshot: ShallowWaterSnapshot,
    ) {
        match self
            .shallow_water_snapshots
            .entry_ref(&SlotKeyRef(slot, node_id))
        {
            EntryRef::Occupied(mut occ) => {
                occ.insert(snapshot);
            }
            EntryRef::Vacant(vac) => {
                vac.insert(snapshot);
            }
        }
    }

    /// Removes any cached [`ShallowWaterSnapshot`] for `(slot, node_id)` (e.g. on simulation reset).
    pub fn remove_shallow_water_snapshot(&mut self, slot: usize, node_id: &str) {
        self.shallow_water_snapshots
            .remove(&SlotKeyRef(slot, node_id));
    }

    /// Records the live animated world `(position, yaw_rad)` of `node_id` for `Follow` cameras.
    pub fn set_live_node_pose(
        &mut self,
        slot: usize,
        node_id: &str,
        position: [f32; 3],
        yaw_rad: f32,
    ) {
        let next = (position, yaw_rad);
        match self.live_node_poses.entry_ref(&SlotKeyRef(slot, node_id)) {
            EntryRef::Occupied(mut occ) => {
                if *occ.get() != next {
                    occ.insert(next);
                    bump_non_zero(&mut self.live_poses_revisions, slot);
                }
            }
            EntryRef::Vacant(vac) => {
                vac.insert(next);
                bump_non_zero(&mut self.live_poses_revisions, slot);
            }
        }
    }

    /// Snapshots all live animated `(position, yaw_rad)` entries for `slot`.
    #[must_use]
    pub fn slot_live_node_poses_snapshot(&self, slot: usize) -> FxHashMap<String, ([f32; 3], f32)> {
        self.live_node_poses
            .iter()
            .filter(|((s, _), _)| *s == slot)
            .map(|((_, id), &pose)| (id.clone(), pose))
            .collect()
    }

    /// Records a live animated `(position, target)` camera pose driven by `camera-path` / `PathAnimation`.
    pub fn set_live_camera_pose(
        &mut self,
        slot: usize,
        camera_id: &str,
        position: [f32; 3],
        target: [f32; 3],
    ) {
        let next = (position, target);
        match self
            .live_camera_poses
            .entry_ref(&SlotKeyRef(slot, camera_id))
        {
            EntryRef::Occupied(mut occ) => {
                if *occ.get() != next {
                    occ.insert(next);
                    bump_non_zero(&mut self.live_poses_revisions, slot);
                }
            }
            EntryRef::Vacant(vac) => {
                vac.insert(next);
                bump_non_zero(&mut self.live_poses_revisions, slot);
            }
        }
    }

    /// Snapshots all live animated camera poses `(position, target)` for `slot`.
    #[must_use]
    pub fn slot_live_camera_poses_snapshot(
        &self,
        slot: usize,
    ) -> FxHashMap<String, ([f32; 3], [f32; 3])> {
        self.live_camera_poses
            .iter()
            .filter(|((s, _), _)| *s == slot)
            .map(|((_, id), &pose)| (id.clone(), pose))
            .collect()
    }

    /// Updates the live selection/hover interaction snapshot for `slot`.
    pub fn set_slot_interaction(
        &mut self,
        slot: usize,
        selected_ids: &[String],
        hovered_id: Option<String>,
        is_editor: bool,
    ) {
        let entry = self.slot_interactions.entry(slot).or_default();
        if entry.selected_ids.as_slice() != selected_ids {
            entry.selected_ids.clear();
            entry.selected_ids.extend(selected_ids.iter().cloned());
        }
        if entry.hovered_id != hovered_id {
            entry.hovered_id = hovered_id;
        }
        entry.is_editor = is_editor;
    }

    /// Clears the live interaction snapshot when `slot` has no active 3D view.
    pub fn clear_slot_interaction(&mut self, slot: usize) {
        self.slot_interactions.remove(&slot);
    }

    /// Synchronizes the live 3D `GIS层` configuration (`地图滤镜`, `地球颜色`, `显示线框`, etc.) for `slot`.
    pub fn set_gis_layer_config(&mut self, slot: usize, config: crate::gis::GisLayerConfig) {
        if self.slot_gis_configs.get(&slot) != Some(&config) {
            self.slot_gis_configs.insert(slot, config);
        }
    }

    /// Returns the live 3D `GIS层` configuration for `slot` (defaults when absent).
    #[must_use]
    pub fn gis_layer_config(&self, slot: usize) -> crate::gis::GisLayerConfig {
        self.slot_gis_configs
            .get(&slot)
            .copied()
            .unwrap_or_default()
    }

    /// Clears the live 3D `GIS层` configuration when `slot` has no active 3D view or closes.
    pub fn clear_gis_layer_config(&mut self, slot: usize) {
        self.slot_gis_configs.remove(&slot);
    }

    /// Returns `true` when `slot` has at least one active selected or hovered target.
    #[must_use]
    pub fn slot_has_active_highlight(&self, slot: usize) -> bool {
        self.slot_interactions
            .get(&slot)
            .is_some_and(|snap| !snap.selected_ids.is_empty() || snap.hovered_id.is_some())
    }

    /// Returns `true` when any slot has an active selected or hovered target.
    #[must_use]
    pub fn has_any_active_highlight(&self) -> bool {
        self.slot_interactions
            .values()
            .any(|snap| !snap.selected_ids.is_empty() || snap.hovered_id.is_some())
    }

    /// Returns the live selection/hover interaction snapshot for `slot`.
    #[must_use]
    pub fn slot_interaction(&self, slot: usize) -> Option<&SlotInteractionSnapshot> {
        self.slot_interactions.get(&slot)
    }

    /// Updates live transform state targets for `slot` (syncing only on changes to avoid allocations).
    pub fn set_slot_transform_targets(
        &mut self,
        slot: usize,
        targets: &HashMap<String, NodeTransformTarget>,
    ) {
        if self.slot_transform_targets.get(&slot) == Some(targets) {
            return;
        }
        if targets.is_empty() {
            self.slot_transform_targets.remove(&slot);
        } else {
            self.slot_transform_targets.insert(slot, targets.clone());
        }
    }

    /// Clears live transform state targets when `slot` has no active 3D view.
    pub fn clear_slot_transform_targets(&mut self, slot: usize) {
        self.slot_transform_targets.remove(&slot);
    }

    /// Returns the live transform state target for `(slot, node_id)` if active.
    #[must_use]
    pub fn slot_transform_target(&self, slot: usize, node_id: &str) -> Option<NodeTransformTarget> {
        self.slot_transform_targets
            .get(&slot)
            .and_then(|map| map.get(node_id))
            .copied()
    }

    /// Stores the active document's `main_camera_id` and cameras for `slot`.
    pub fn set_slot_cameras(
        &mut self,
        slot: usize,
        main_camera_id: Option<String>,
        cameras: Vec<TwinCameraDef>,
    ) {
        self.slot_cameras.insert(slot, (main_camera_id, cameras));
    }

    /// Returns `(main_camera_id, cameras)` stored for `slot`.
    #[must_use]
    pub fn slot_cameras(&self, slot: usize) -> Option<&(Option<String>, Vec<TwinCameraDef>)> {
        self.slot_cameras.get(&slot)
    }

    /// Registers the primary root entity for `(slot, node_id)`.
    pub fn register_root(&mut self, slot: usize, node_id: &str, entity: Entity) {
        let record = self
            .records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default();
        record.root_entity = Some(entity);
        record.static_batch_chunk = None;
        self.entity_to_node
            .insert(entity, (slot, node_id.to_owned()));
    }

    /// Registers a static batch chunk entity as the temporary rendering owner of `(slot, node_id)`.
    pub fn register_static_batch_member(
        &mut self,
        slot: usize,
        node_id: &str,
        chunk_entity: Entity,
    ) {
        let record = self
            .records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default();
        record.root_entity = None;
        record.static_batch_chunk = Some(chunk_entity);
    }

    /// Clears the static batch chunk membership for `(slot, node_id)`.
    pub fn clear_static_batch_member(&mut self, slot: usize, node_id: &str) {
        if let Some(slot_records) = self.records.get_mut(&slot)
            && let Some(record) = slot_records.get_mut(node_id)
        {
            record.static_batch_chunk = None;
        }
    }

    /// Returns `true` when `(slot, node_id)` is currently rendered via a static batch chunk.
    #[must_use]
    pub fn is_static_batched(&self, slot: usize, node_id: &str) -> bool {
        self.get(slot, node_id)
            .is_some_and(|r| r.static_batch_chunk.is_some())
    }

    /// Registers a child/auxiliary entity for `(slot, node_id)`.
    pub fn register_child(&mut self, slot: usize, node_id: &str, child: Entity) {
        self.records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default()
            .child_entities
            .push(child);
        self.entity_to_node
            .insert(child, (slot, node_id.to_owned()));
    }

    /// Replaces the tracked child entities for `(slot, node_id)` and keeps reverse entity lookup in sync.
    pub fn set_children(&mut self, slot: usize, node_id: &str, children: Vec<Entity>) {
        let record = self
            .records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default();
        for old in record.child_entities.drain(..) {
            self.entity_to_node.remove(&old);
        }
        for &child in &children {
            self.entity_to_node
                .insert(child, (slot, node_id.to_owned()));
        }
        record.child_entities = children;
    }

    /// Registers a resolved `StandardMaterial` handle for `(slot, node_id)`.
    pub fn register_material(&mut self, slot: usize, node_id: &str, mat: Handle<StandardMaterial>) {
        self.records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default()
            .material_handles
            .push(mat);
    }

    /// Associates a monomer ID (e.g. 3D Tiles `单体化`) with `(slot, node_id)`.
    pub fn register_monomer_id(&mut self, slot: usize, node_id: &str, monomer_id: String) {
        let record = self
            .records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default();
        if !record.monomer_ids.contains(&monomer_id) {
            record.monomer_ids.push(monomer_id);
        }
    }

    /// Stores resolved world-space AABB bounds for `(slot, node_id)`.
    pub fn set_world_bounds(&mut self, slot: usize, node_id: &str, bounds: NodeWorldBounds) {
        let record = self
            .records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default();
        if record.world_bounds != Some(bounds) {
            record.world_bounds = Some(bounds);
            bump_non_zero(&mut self.bounds_revisions, slot);
        }
    }

    /// Reads resolved world-space AABB bounds for `(slot, node_id)`, if registered.
    #[must_use]
    pub fn get_world_bounds(&self, slot: usize, node_id: &str) -> Option<NodeWorldBounds> {
        self.records
            .get(&slot)
            .and_then(|m| m.get(node_id))
            .and_then(|rec| rec.world_bounds)
    }

    /// Stores dynamic selection/hover highlight metadata for `(slot, node_id)`.
    pub fn set_highlight_meta(&mut self, slot: usize, node_id: &str, meta: NodeHighlightMeta) {
        self.records
            .entry(slot)
            .or_default()
            .entry_ref(node_id)
            .or_default()
            .highlight_meta = Some(meta);
    }

    /// Resolves `(sel_rim, highlight_color)` (`1.0` selected, `0.45` hovered, `0.0` idle) from
    /// the live [`SlotInteractionSnapshot`] when `slot` has an active interaction snapshot.
    #[must_use]
    pub fn resolve_live_highlight(&self, slot: usize, node_id: &str) -> Option<(f32, Vec4)> {
        let snap = self.slot_interactions.get(&slot)?;
        let meta = self
            .get(slot, node_id)
            .and_then(|r| r.highlight_meta.as_ref());
        let src_id = meta.and_then(|m| m.source_layer_id.as_deref());

        let direct_selected = snap
            .selected_ids
            .iter()
            .any(|s| s == node_id || src_id == Some(s.as_str()));
        let inherited_selected = !direct_selected
            && meta.is_some_and(|m| {
                m.ancestor_ids
                    .iter()
                    .any(|anc| snap.selected_ids.iter().any(|s| s == anc))
            });
        let direct_hovered = !direct_selected
            && !inherited_selected
            && snap
                .hovered_id
                .as_deref()
                .is_some_and(|h| h == node_id || src_id == Some(h));
        let inherited_hovered = !direct_selected
            && !inherited_selected
            && !direct_hovered
            && meta.is_some_and(|m| {
                m.ancestor_ids
                    .iter()
                    .any(|anc| snap.hovered_id.as_deref() == Some(anc.as_str()))
            });

        let allow = match meta {
            Some(m) => {
                if snap.is_editor {
                    m.editor_allow_highlight
                } else {
                    m.runtime_allow_highlight
                }
            }
            None => false,
        };
        let hl_color = match meta {
            Some(m) => {
                if direct_selected || direct_hovered {
                    if m.own_highlight_color.w > 0.5 {
                        m.own_highlight_color
                    } else {
                        m.inherited_highlight_color
                    }
                } else if m.inherited_highlight_color.w > 0.5 {
                    m.inherited_highlight_color
                } else {
                    m.own_highlight_color
                }
            }
            None => Vec4::ZERO,
        };
        let rim = if allow && (direct_selected || inherited_selected) {
            1.0
        } else if allow && (direct_hovered || inherited_hovered) {
            0.45
        } else {
            0.0
        };
        Some((rim, hl_color))
    }

    /// Returns `true` when `slot` is in `RenderMode::Editor` and `node_id` (or its paired layer / ancestor) is selected.
    #[must_use]
    pub fn is_selected_in_editor(&self, slot: usize, node_id: &str) -> bool {
        let Some(snap) = self.slot_interactions.get(&slot) else {
            return false;
        };
        if !snap.is_editor || snap.selected_ids.is_empty() {
            return false;
        }
        let meta = self
            .get(slot, node_id)
            .and_then(|r| r.highlight_meta.as_ref());
        let src_id = meta.and_then(|m| m.source_layer_id.as_deref());
        snap.selected_ids
            .iter()
            .any(|s| s == node_id || src_id == Some(s.as_str()))
            || meta.is_some_and(|m| {
                m.ancestor_ids
                    .iter()
                    .any(|anc| snap.selected_ids.iter().any(|s| s == anc))
            })
    }

    /// Looks up the visual record for `(slot, node_id)`.
    #[must_use]
    pub fn get(&self, slot: usize, node_id: &str) -> Option<&NodeVisualRecord> {
        self.records.get(&slot)?.get(node_id)
    }

    /// Reverse-looks up `(slot, node_id)` for a spawned Bevy [`Entity`].
    #[must_use]
    pub fn lookup_entity(&self, entity: Entity) -> Option<&(usize, String)> {
        self.entity_to_node.get(&entity)
    }

    /// Returns a snapshot of resolved [`NodeWorldBounds`] keyed by `node_id` for `slot`.
    #[must_use]
    pub fn slot_bounds_snapshot(&self, slot: usize) -> HashMap<String, NodeWorldBounds> {
        let Some(slot_records) = self.records.get(&slot) else {
            return HashMap::new();
        };
        slot_records
            .iter()
            .filter_map(|(id, rec)| rec.world_bounds.map(|b| (id.clone(), b)))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_raycast_ignores_gaps_and_keeps_world_distance_under_scale() {
        let mesh = Mesh::from(Cuboid::new(2.0, 2.0, 2.0));
        let mut ray = ModelRaycast::default();
        let forward = [0.0, 0.0, -1.0];
        assert_eq!(ray.distance_or_bounds(1.0), Some(1.0));
        for x in [-3.0, 3.0] {
            let pose = GlobalTransform::from_translation(Vec3::new(x, 0.0, -3.0));
            ray.test(&mesh, &pose, [0.0; 3], forward);
        }
        assert_eq!(ray.distance_or_bounds(1.0), None);
        for z in [-10.0, -6.0, -12.0] {
            let pose = Transform::from_xyz(0.0, 0.0, z).with_scale(Vec3::new(0.5, 1.0, 2.0));
            ray.test(&mesh, &pose.into(), [0.0; 3], forward);
        }
        assert_eq!(ray.distance_or_bounds(1.0), Some(4.0));
    }

    #[test]
    fn registry_tracks_entities_bounds_and_clears_per_slot() {
        let mut world = World::new();
        let e_root = world.spawn_empty().id();
        let e_child = world.spawn_empty().id();
        let e_other = world.spawn_empty().id();

        let mut reg = NodeVisualRegistry::default();
        reg.register_root(0, "node-a", e_root);
        reg.register_child(0, "node-a", e_child);
        reg.register_monomer_id(0, "node-a", "mono-1".to_owned());
        reg.set_world_bounds(
            0,
            "node-a",
            NodeWorldBounds {
                center: [1.0, 2.0, 3.0],
                size: [4.0, 5.0, 6.0],
            },
        );
        reg.register_root(1, "node-b", e_other);

        assert_eq!(reg.lookup_entity(e_root), Some(&(0, "node-a".to_owned())));
        assert_eq!(reg.lookup_entity(e_child), Some(&(0, "node-a".to_owned())));
        assert_eq!(
            reg.get(0, "node-a").and_then(|r| r.root_entity),
            Some(e_root)
        );

        let snap = reg.slot_bounds_snapshot(0);
        assert_eq!(
            snap.get("node-a"),
            Some(&NodeWorldBounds {
                center: [1.0, 2.0, 3.0],
                size: [4.0, 5.0, 6.0],
            })
        );

        reg.clear_slot(0);
        assert!(reg.get(0, "node-a").is_none());
        assert!(reg.lookup_entity(e_root).is_none());
        assert!(reg.lookup_entity(e_child).is_none());
        assert!(reg.get(1, "node-b").is_some());
        assert_eq!(reg.lookup_entity(e_other), Some(&(1, "node-b".to_owned())));
    }

    #[test]
    fn resolve_live_highlight_supports_direct_paired_and_ancestor_selection_in_editor_and_runtime()
    {
        let mut reg = NodeVisualRegistry::default();
        assert_eq!(reg.resolve_live_highlight(0, "leaf-1"), None);

        reg.set_highlight_meta(
            0,
            "leaf-1",
            NodeHighlightMeta {
                source_layer_id: Some("layer-1".to_owned()),
                ancestor_ids: vec!["grp-building".to_owned()],
                editor_allow_highlight: true,
                runtime_allow_highlight: true,
                own_highlight_color: Vec4::ZERO,
                inherited_highlight_color: Vec4::new(0.2, 0.8, 1.0, 1.0),
            },
        );

        // Editor idle -> hover -> paired-layer select -> ancestor select
        reg.set_slot_interaction(0, &[], None, true);
        assert!(!reg.has_any_active_highlight());
        assert!(!reg.slot_has_active_highlight(0));
        assert_eq!(
            reg.resolve_live_highlight(0, "leaf-1"),
            Some((0.0, Vec4::new(0.2, 0.8, 1.0, 1.0)))
        );

        reg.set_slot_interaction(0, &[], Some("leaf-1".to_owned()), true);
        assert!(reg.has_any_active_highlight());
        assert!(reg.slot_has_active_highlight(0));
        assert!(!reg.slot_has_active_highlight(1));
        assert_eq!(
            reg.resolve_live_highlight(0, "leaf-1"),
            Some((0.45, Vec4::new(0.2, 0.8, 1.0, 1.0)))
        );

        reg.set_slot_interaction(0, &["layer-1".to_owned()], None, true);
        assert!(reg.has_any_active_highlight());
        assert!(reg.slot_has_active_highlight(0));
        assert_eq!(
            reg.resolve_live_highlight(0, "leaf-1"),
            Some((1.0, Vec4::new(0.2, 0.8, 1.0, 1.0)))
        );
        assert!(reg.is_selected_in_editor(0, "leaf-1"));

        // Runtime mode respects runtime_allow_highlight on ancestor group selection
        reg.set_slot_interaction(0, &["grp-building".to_owned()], None, false);
        assert!(reg.slot_has_active_highlight(0));
        assert_eq!(
            reg.resolve_live_highlight(0, "leaf-1"),
            Some((1.0, Vec4::new(0.2, 0.8, 1.0, 1.0)))
        );
        assert!(!reg.is_selected_in_editor(0, "leaf-1"));

        // Unregistered legacy/unpaired entity must never receive yellow Editor highlight wash.
        reg.set_slot_interaction(0, &["legacy-cuboid-1".to_owned()], None, true);
        assert_eq!(
            reg.resolve_live_highlight(0, "legacy-cuboid-1"),
            Some((0.0, Vec4::ZERO))
        );

        reg.clear_slot_interaction(0);
        assert!(!reg.has_any_active_highlight());
        assert!(!reg.slot_has_active_highlight(0));
    }

    #[test]
    fn terrain_heightfield_collider_raycasts_oblique_peaks_respects_holes_and_samples_heights() {
        // 4x4 grid (subdivisions=4 -> 5x5 vertices) spanning [-20, 20] x [-20, 20] with a 30m central peak
        let width = 40.0_f32;
        let depth = 40.0_f32;
        let segs = 4_usize;
        let cols = segs + 1;
        let mut positions = Vec::with_capacity(cols * cols);
        for r in 0..cols {
            let z = (r as f32 / segs as f32 - 0.5) * depth;
            for c in 0..cols {
                let x = (c as f32 / segs as f32 - 0.5) * width;
                let y = if r == 2 && c == 2 { 30.0 } else { 0.0 };
                positions.push([x, y, z]);
            }
        }
        let mut holes = vec![false; segs * segs];
        // Carve cell (0, 0) covering x in [-20, -10], z in [-20, -10]
        holes[0] = true;

        let collider = TerrainHeightfieldCollider::from_positions(
            "terrain-1".to_owned(),
            width,
            depth,
            segs as u32,
            &positions,
            holes,
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("collider");

        // Oblique ray aimed at the 30m central peak from (0, 20, 40) pointing toward (0, 20, 0):
        // A naive y=0 plane raycast would miss or shoot far past z=-20; true heightfield DDA must hit the peak slope near y ~ 20!
        let (hit, dist) = collider
            .raycast([0.0, 20.0, 40.0], [0.0, 0.0, -1.0], false)
            .expect("oblique ray must hit raised mountain flank");
        assert!(
            hit[1] > 18.0 && hit[1] < 22.0,
            "expected hit near y=20 on peak slope, got {hit:?}"
        );
        assert!(
            hit[2] > 0.0 && hit[2] < 10.0,
            "expected hit on front face of peak (z in 0..10), got {hit:?}"
        );
        assert!(dist > 25.0 && dist < 45.0, "unexpected dist {dist}");

        // Vertical ray over carved hole cell (-15, 20, -15) passes through when include_holes=false,
        // and hits y=0 surface when include_holes=true (for Ctrl+Hole restore).
        assert!(
            collider
                .raycast([-15.0, 20.0, -15.0], [0.0, -1.0, 0.0], false)
                .is_none(),
            "ray must pass through carved hole when include_holes=false"
        );
        let (hole_hit, _) = collider
            .raycast([-15.0, 20.0, -15.0], [0.0, -1.0, 0.0], true)
            .expect("ray must hit carved hole when include_holes=true");
        assert!(
            hole_hit[1].abs() < 1e-3,
            "hole surface hit should be y=0, got {hole_hit:?}"
        );

        // Height sampling returns 30m at peak, None inside hole (when !include_holes), Some(0) when include_holes
        let peak_h = collider
            .sample_world_height(0.0, 0.0, false)
            .expect("peak sample");
        assert!(
            (peak_h - 30.0).abs() < 1e-3,
            "expected peak 30.0, got {peak_h}"
        );
        assert!(collider.sample_world_height(-15.0, -15.0, false).is_none());
        assert_eq!(collider.sample_world_height(-15.0, -15.0, true), Some(0.0));
        assert!(collider.sample_world_height(999.0, 0.0, true).is_none());

        // Registry tracks revision, in-place transform updates, and clears cleanly per slot
        let mut reg = NodeVisualRegistry::default();
        assert_eq!(reg.terrain_collider_revision(0), 0);
        reg.set_terrain_collider(0, collider.clone());
        let rev1 = reg.terrain_collider_revision(0);
        assert!(rev1 > 0);
        assert_eq!(reg.slot_terrain_colliders_snapshot(0).len(), 1);

        let moved_affine = bevy::math::Affine3A::from_scale_rotation_translation(
            Vec3::new(2.0, 1.5, 2.0),
            Quat::from_rotation_y(std::f32::consts::FRAC_PI_4),
            Vec3::new(50.0, 10.0, -30.0),
        );
        assert!(reg.update_terrain_collider_transform(0, "terrain-1", moved_affine));
        let rev2 = reg.terrain_collider_revision(0);
        assert!(
            rev2 > rev1,
            "in-place collider transform update must bump revision"
        );
        let moved_snap = reg.slot_terrain_colliders_snapshot(0);
        let moved_peak = moved_snap[0]
            .sample_world_height(50.0, -30.0, false)
            .expect("moved peak");
        assert!(
            (moved_peak - (10.0 + 30.0 * 1.5)).abs() < 1e-2,
            "expected moved/scaled peak at 55.0m, got {moved_peak}"
        );

        // Tilted terrain (pitch=20deg) with central peak: sample_world_height must match vertical raycast
        let tilted_affine = bevy::math::Affine3A::from_rotation_translation(
            Quat::from_rotation_x(20.0_f32.to_radians()),
            Vec3::new(0.0, 5.0, 0.0),
        );
        let mut tilted = collider;
        assert!(tilted.set_world_affine(tilted_affine));
        let (tilted_ray_hit, _) = tilted
            .raycast([0.0, 120.0, 2.0], [0.0, -1.0, 0.0], false)
            .expect("vertical ray on tilted peak");
        let tilted_sampled_y = tilted
            .sample_world_height(0.0, 2.0, false)
            .expect("tilted height sample");
        assert!(
            (tilted_sampled_y - tilted_ray_hit[1]).abs() < 1e-3,
            "tilted sample_world_height ({tilted_sampled_y}) must match exact vertical raycast ({})",
            tilted_ray_hit[1]
        );

        reg.clear_slot(0);
        assert!(reg.slot_terrain_colliders_snapshot(0).is_empty());
        assert!(reg.terrain_collider_revision(0) > rev2);
    }

    #[test]
    fn bounds_and_poses_revisions_track_mutations_and_remove_node_cleans_marker_subkeys() {
        let mut world = World::new();
        let e_root = world.spawn_empty().id();
        let e_child = world.spawn_empty().id();
        let e_other = world.spawn_empty().id();

        let mut reg = NodeVisualRegistry::default();
        assert_eq!(reg.bounds_revision(0), 0);
        assert_eq!(reg.live_poses_revision(0), 0);

        reg.register_root(0, "m1", e_root);
        reg.register_child(0, "m1", e_child);
        reg.register_root(0, "m2", e_other);

        let b1 = NodeWorldBounds {
            center: [1.0, 2.0, 3.0],
            size: [2.0, 2.0, 2.0],
        };
        reg.set_world_bounds(0, "m1", b1);
        let b_rev1 = reg.bounds_revision(0);
        assert!(b_rev1 > 0);
        // Identical bounds write must not bump revision.
        reg.set_world_bounds(0, "m1", b1);
        assert_eq!(reg.bounds_revision(0), b_rev1);

        reg.set_world_bounds(0, "m1::a", b1);
        reg.set_world_bounds(0, "m1::b", b1);
        reg.set_world_bounds(0, "m2", b1);
        reg.set_world_bounds(0, "m2::a", b1);

        reg.set_live_node_pose(0, "m1::a", [1.0, 0.0, 0.0], 0.5);
        let p_rev1 = reg.live_poses_revision(0);
        assert!(p_rev1 > 0);
        // Identical node pose write must not bump revision.
        reg.set_live_node_pose(0, "m1::a", [1.0, 0.0, 0.0], 0.5);
        assert_eq!(reg.live_poses_revision(0), p_rev1);

        reg.set_live_camera_pose(0, "cam-main", [0.0, 5.0, 10.0], [0.0, 0.0, 0.0]);
        let p_rev2 = reg.live_poses_revision(0);
        assert!(p_rev2 > p_rev1);
        reg.set_live_camera_pose(0, "cam-main", [0.0, 5.0, 10.0], [0.0, 0.0, 0.0]);
        assert_eq!(reg.live_poses_revision(0), p_rev2);

        let positions = vec![
            [-5.0, 0.0, -5.0],
            [5.0, 0.0, -5.0],
            [-5.0, 0.0, 5.0],
            [5.0, 0.0, 5.0],
        ];
        let c1 = TerrainHeightfieldCollider::from_positions(
            "m1".to_owned(),
            10.0,
            10.0,
            2,
            &positions,
            Vec::new(),
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("c1");
        let c2 = TerrainHeightfieldCollider::from_positions(
            "m2".to_owned(),
            10.0,
            10.0,
            2,
            &positions,
            Vec::new(),
            bevy::math::Affine3A::IDENTITY,
        )
        .expect("c2");
        reg.set_terrain_collider(0, c1);
        reg.set_terrain_collider(0, c2);

        let b_rev_before = reg.bounds_revision(0);
        reg.remove_node(0, "m1");
        assert!(reg.bounds_revision(0) > b_rev_before);
        assert!(reg.live_poses_revision(0) > p_rev2);

        let bounds = reg.slot_bounds_snapshot(0);
        assert!(!bounds.contains_key("m1"));
        assert!(!bounds.contains_key("m1::a"));
        assert!(!bounds.contains_key("m1::b"));
        assert!(bounds.contains_key("m2"));
        assert!(bounds.contains_key("m2::a"));

        assert!(reg.get(0, "m1").is_none());
        assert!(reg.lookup_entity(e_root).is_none());
        assert!(reg.lookup_entity(e_child).is_none());
        assert!(reg.lookup_entity(e_other).is_some());
        assert!(!reg.slot_live_node_poses_snapshot(0).contains_key("m1::a"));
        assert!(
            reg.slot_live_camera_poses_snapshot(0)
                .contains_key("cam-main")
        );
        let colliders = reg.slot_terrain_colliders_snapshot(0);
        assert_eq!(colliders.len(), 1);
        assert_eq!(colliders[0].node_id, "m2");
    }
}
