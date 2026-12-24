//! 2D heightfield shallow-water fluid simulation (`ShallowWater`) with GIS depth capture & foam (`F11.2`).

use bevy::{
    asset::{AssetId, RenderAssetUsages},
    ecs::system::SystemParam,
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, PrimitiveTopology, VertexAttributeValues},
    pbr::StandardMaterial,
    platform::collections::HashSet,
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};
use digitaltwin_scene::{
    TwinNodePayload, TwinOutflowPoint, TwinWaterKind, TwinWaterMaterialConfig, TwinWaterWaveKind,
};
use parking_lot::Mutex;

use crate::{
    events3d::Pending3dEvents,
    materials::water::{
        WaterAnimatedMaterial, WaterExtendedMaterial, WaterSurfaceRuntime, WaterUpgradeSpec,
        apply_water_spec_to_extended_material, build_water_extended_material,
        build_water_standard_material,
    },
    postfx::parse_hex_color,
    registry::{NodeVisualRegistry, NodeWorldBounds, ShallowWaterSnapshot},
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
};
use digitaltwin_protocol::CanvasEvent;

type PendingSkipEntry = (Option<AssetId<StandardMaterial>>, String);

static SKIP_SHALLOW_WATER_QUEUE: Mutex<Vec<PendingSkipEntry>> = Mutex::new(Vec::new());

/// Records a node ID flagged with `skip_shallow_water = true` for `capture_gis_depth` exclusion.
pub fn record_shallow_water_skip_node(node_id: &str) {
    if node_id.is_empty() {
        return;
    }
    let mut guard = SKIP_SHALLOW_WATER_QUEUE.lock();
    if guard.len() >= 1024 {
        guard.drain(0..512);
    }
    guard.push((None, node_id.to_owned()));
}

/// Records a node ID and its `StandardMaterial` asset ID flagged with `skip_shallow_water = true`
/// so multi-App environments only drain entries belonging to their own world.
pub fn record_shallow_water_skip_handle(mat_id: AssetId<StandardMaterial>, node_id: &str) {
    if node_id.is_empty() {
        return;
    }
    let mut guard = SKIP_SHALLOW_WATER_QUEUE.lock();
    if guard.len() >= 1024 {
        guard.drain(0..512);
    }
    guard.push((Some(mat_id), node_id.to_owned()));
}

/// Resource tracking node IDs excluded from shallow-water obstacle depth capture.
#[derive(Resource, Default, Debug)]
pub struct ShallowWaterSkipRegistry {
    excluded_node_ids: HashSet<String>,
}

impl ShallowWaterSkipRegistry {
    /// Drains all newly flagged `skip_shallow_water` node IDs.
    pub fn drain_pending(&mut self) {
        let mut guard = SKIP_SHALLOW_WATER_QUEUE.lock();
        for (_, node_id) in guard.drain(..) {
            self.excluded_node_ids.insert(node_id);
        }
    }

    /// Drains queued `skip_shallow_water` entries matching active entities/materials in this `App`.
    ///
    /// Returns `true` when at least one new `node_id` was added.
    pub fn drain_pending_matching(
        &mut self,
        std_materials: Option<&Assets<StandardMaterial>>,
        visual_registry: Option<&NodeVisualRegistry>,
        active_slots: &[usize],
    ) -> bool {
        if active_slots.is_empty() {
            return false;
        }
        let mut guard = SKIP_SHALLOW_WATER_QUEUE.lock();
        if guard.is_empty() {
            return false;
        }
        let mut added = false;
        let mut retained = Vec::new();
        for (maybe_mat, node_id) in guard.drain(..) {
            let in_visual_reg = visual_registry
                .is_some_and(|reg| active_slots.iter().any(|&s| reg.get(s, &node_id).is_some()));
            let in_std_mats = maybe_mat
                .is_some_and(|id| std_materials.is_some_and(|mats| mats.get(id).is_some()));
            if in_visual_reg || in_std_mats {
                if self.excluded_node_ids.insert(node_id) {
                    added = true;
                }
            } else {
                retained.push((maybe_mat, node_id));
            }
        }
        if retained.len() > 1024 {
            let excess = retained.len() - 1024;
            retained.drain(0..excess);
        }
        *guard = retained;
        added
    }

    /// Returns `true` if `node_id` is excluded from shallow-water depth capture.
    #[must_use]
    pub fn is_excluded(&self, node_id: &str) -> bool {
        self.excluded_node_ids.contains(node_id)
    }
}

/// 2D Eulerian heightfield shallow-water fluid simulation state attached to `ShallowWater` entities.
#[derive(Component, Debug, Clone)]
pub struct ShallowWaterSimState {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning scene node ID.
    pub node_id: String,
    /// Simulation basin X width in meters.
    pub sim_width: f32,
    /// Simulation basin Z length in meters.
    pub sim_length: f32,
    /// Grid column count (`16..=192`).
    pub nx: usize,
    /// Grid row count (`16..=192`).
    pub nz: usize,
    /// Cell spacing along X in meters.
    pub cell_dx: f32,
    /// Cell spacing along Z in meters.
    pub cell_dz: f32,
    /// Simulation playback speed multiplier.
    pub update_speed: f32,
    /// Whether simulation stepping is active (`play` / `pause`).
    pub running: bool,
    /// Whether dynamic wave/shoreline foam is generated.
    pub foam_enabled: bool,
    /// Shallow water refraction tint (`#RRGGBB`).
    pub refraction_color: String,
    /// Shallow water scatter tint (`#RRGGBB`).
    pub scatter_color: String,
    /// Maximum optical depth clamp in meters.
    pub max_transparent_depth: f32,
    /// Active water outflow emitters (`出水点`).
    pub outflow_points: Vec<TwinOutflowPoint>,
    /// Per-cell water column depth above `bed_height` (meters).
    pub height: Vec<f32>,
    /// Per-cell captured obstacle/terrain bed elevation (meters).
    pub bed_height: Vec<f32>,
    /// Per-cell X velocity (m/s).
    pub vel_x: Vec<f32>,
    /// Per-cell Z velocity (m/s).
    pub vel_z: Vec<f32>,
    /// Per-cell dynamic foam intensity (`0.0..=1.0`).
    pub foam: Vec<f32>,
    /// Packed `Rgba8Unorm` texture buffer (`R=height, G=vx, B=vz, A=foam`).
    pub rgba_scratch: Vec<u8>,
    /// World center used to convert `NodeWorldBounds` into grid coordinates during delayed capture.
    pub world_center: Vec3,
    /// Whether delayed `capture_gis_depth` needs to run on the next `PostUpdate`.
    pub needs_depth_capture: bool,
    /// Whether CPU buffers need uploading to GPU `Image`/`Mesh`.
    pub dirty_gpu: bool,
    /// Allocated `Rgba8Unorm` simulation texture handle.
    pub height_image_handle: Option<Handle<Image>>,
    /// Water surface mesh handle updated with displaced heightfield vertices.
    pub mesh_handle: Handle<Mesh>,
    /// Fallback `StandardMaterial` used prior to `WaterExtendedMaterial` upgrade.
    pub base_standard: StandardMaterial,
    /// Whether this shallow-water body renders only at night (`onlyAtNight`).
    pub only_at_night: bool,
    /// Optional velocity heatmap max speed in m/s (`> 0.0` when `heatmap-enabled == true`).
    pub heatmap_max_speed: f32,
    /// Linear RGB start color for velocity heatmap (`heatmap-start-color`).
    pub heatmap_start_rgb: [f32; 3],
    /// Linear RGB end color for velocity heatmap (`heatmap-end-color`).
    pub heatmap_end_rgb: [f32; 3],
    /// Number of bounds entries observed during the last `capture_gis_depth` pass.
    pub last_bounds_count: usize,
    /// Terrain mesh revision signature observed during the last `capture_gis_depth` pass.
    pub last_terrain_revision: u64,
    /// Cumulative simulation step count (`更新次数` in ShanHaiBi Code tab).
    pub update_count: u64,
    /// Last `update_count` emitted to JS over `DTEV` (`u64::MAX` forces an immediate sync).
    pub last_reported_update_count: u64,
    /// Elapsed wall time since the last `shallowWaterUpdate` `DTEV` emission (seconds).
    pub event_emit_accum_sec: f32,
    /// Monotonic reset revision (`resetTick`) from node props.
    pub reset_tick: i64,
    /// Monotonic GIS depth capture revision (`gisCaptureTick`) from node props.
    pub last_gis_capture_tick: i64,
    /// Per-emitter `(ignore_y, rise_height)` overrides corresponding to `outflow_points`.
    pub emitter_overrides: Vec<(bool, f32)>,
    /// Active [`WaterExtendedMaterial`] handle once upgraded, mutated in place on edits.
    pub water_mat_handle: Option<Handle<WaterExtendedMaterial>>,
    /// Resolved water material upgrade specification (honoring bound `浅水模拟材质`).
    pub water_spec: WaterUpgradeSpec,
    /// True once upgraded to `MeshMaterial3d<WaterExtendedMaterial>`.
    pub material_upgraded: bool,
}

/// Queued zero-despawn in-place update for a live `ShallowWater` entity.
#[derive(Component, Debug, Clone)]
pub struct PendingShallowWaterInPlaceUpdate {
    /// Updated basin X width in meters.
    pub sim_width: f32,
    /// Updated basin Z length in meters.
    pub sim_length: f32,
    /// Updated simulation cell size target (`precision`).
    pub precision: f32,
    /// Updated simulation speed multiplier.
    pub update_speed: f32,
    /// Updated running/paused state.
    pub running: bool,
    /// Updated foam enable flag.
    pub foam_enabled: bool,
    /// Updated refraction color hex string.
    pub refraction_color: String,
    /// Updated scatter color hex string.
    pub scatter_color: String,
    /// Updated max transparent depth in meters.
    pub max_transparent_depth: f32,
    /// Updated outflow emitters (`出水点`).
    pub outflow_points: Vec<TwinOutflowPoint>,
    /// Per-emitter `(ignore_y, rise_height)` overrides.
    pub emitter_overrides: Vec<(bool, f32)>,
    /// Updated water material upgrade specification.
    pub water_spec: WaterUpgradeSpec,
    /// Updated fallback standard material.
    pub base_standard: StandardMaterial,
    /// Updated night-only flag.
    pub only_at_night: bool,
    /// Updated velocity heatmap max speed (`0.0` when disabled).
    pub heatmap_max_speed: f32,
    /// Updated velocity heatmap start linear RGB.
    pub heatmap_start_rgb: [f32; 3],
    /// Updated velocity heatmap end linear RGB.
    pub heatmap_end_rgb: [f32; 3],
    /// Updated monotonic reset tick.
    pub reset_tick: i64,
    /// Updated monotonic GIS capture tick.
    pub gis_capture_tick: i64,
}

impl ShallowWaterSimState {
    /// Creates a new shallow-water simulation basin with grid resolution derived from `precision`.
    #[must_use]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        slot: usize,
        node_id: String,
        sim_width: f32,
        sim_length: f32,
        precision: f32,
        update_speed: f32,
        running: bool,
        foam_enabled: bool,
        refraction_color: String,
        scatter_color: String,
        max_transparent_depth: f32,
        outflow_points: Vec<TwinOutflowPoint>,
        world_center: Vec3,
        mesh_handle: Handle<Mesh>,
        base_standard: StandardMaterial,
    ) -> Self {
        let w = if sim_width.is_finite() {
            sim_width.abs().clamp(2.0, 2000.0)
        } else {
            40.0
        };
        let l = if sim_length.is_finite() {
            sim_length.abs().clamp(2.0, 2000.0)
        } else {
            40.0
        };
        let cell_target = if precision.is_finite() {
            precision.clamp(0.15, 20.0)
        } else {
            1.0
        };
        let nx = ((w / cell_target).round() as usize).clamp(16, 192);
        let nz = ((l / cell_target).round() as usize).clamp(16, 192);
        let cell_dx = w / nx as f32;
        let cell_dz = l / nz as f32;
        let count = nx * nz;

        let mut sim = Self {
            slot,
            node_id,
            sim_width: w,
            sim_length: l,
            nx,
            nz,
            cell_dx,
            cell_dz,
            update_speed: if update_speed.is_finite() {
                update_speed.clamp(0.0, 10.0)
            } else {
                1.0
            },
            running,
            foam_enabled,
            refraction_color,
            scatter_color,
            max_transparent_depth: if max_transparent_depth.is_finite() {
                max_transparent_depth.clamp(0.2, 200.0)
            } else {
                8.0
            },
            outflow_points,
            height: vec![0.0; count],
            bed_height: vec![0.0; count],
            vel_x: vec![0.0; count],
            vel_z: vec![0.0; count],
            foam: vec![0.0; count],
            rgba_scratch: vec![0; count * 4],
            world_center,
            needs_depth_capture: true,
            dirty_gpu: true,
            height_image_handle: None,
            mesh_handle,
            base_standard,
            only_at_night: false,
            heatmap_max_speed: 0.0,
            heatmap_start_rgb: [0.02, 0.65, 0.85],
            heatmap_end_rgb: [0.92, 0.12, 0.12],
            last_bounds_count: 0,
            last_terrain_revision: 0,
            update_count: 0,
            last_reported_update_count: u64::MAX,
            event_emit_accum_sec: 0.0,
            reset_tick: 0,
            last_gis_capture_tick: 0,
            emitter_overrides: Vec::new(),
            water_mat_handle: None,
            water_spec: WaterUpgradeSpec::default(),
            material_upgraded: false,
        };
        sim.pack_rgba();
        sim
    }

    /// Reallocates grid buffers in place when basin dimensions or `precision` change.
    pub fn resize_grid(&mut self, sim_width: f32, sim_length: f32, precision: f32) -> bool {
        let w = if sim_width.is_finite() {
            sim_width.abs().clamp(2.0, 2000.0)
        } else {
            40.0
        };
        let l = if sim_length.is_finite() {
            sim_length.abs().clamp(2.0, 2000.0)
        } else {
            40.0
        };
        let cell_target = if precision.is_finite() {
            precision.clamp(0.15, 20.0)
        } else {
            1.0
        };
        let nx = ((w / cell_target).round() as usize).clamp(16, 192);
        let nz = ((l / cell_target).round() as usize).clamp(16, 192);
        if (self.sim_width - w).abs() < 1e-3
            && (self.sim_length - l).abs() < 1e-3
            && self.nx == nx
            && self.nz == nz
        {
            return false;
        }
        self.sim_width = w;
        self.sim_length = l;
        self.nx = nx;
        self.nz = nz;
        self.cell_dx = w / nx as f32;
        self.cell_dz = l / nz as f32;
        let count = nx * nz;
        self.height = vec![0.0; count];
        self.bed_height = vec![0.0; count];
        self.vel_x = vec![0.0; count];
        self.vel_z = vec![0.0; count];
        self.foam = vec![0.0; count];
        self.rgba_scratch = vec![0; count * 4];
        self.needs_depth_capture = true;
        self.pack_rgba();
        self.dirty_gpu = true;
        true
    }

    /// Starts or resumes simulation stepping (`running = true`).
    pub fn play(&mut self) {
        self.running = true;
    }

    /// Pauses simulation stepping (`running = false`).
    pub fn pause(&mut self) {
        self.running = false;
    }

    /// Resets water height, velocities, foam, and step counter back to dry initial state.
    pub fn reset(&mut self) {
        self.height.fill(0.0);
        self.vel_x.fill(0.0);
        self.vel_z.fill(0.0);
        self.foam.fill(0.0);
        self.update_count = 0;
        self.last_reported_update_count = u64::MAX;
        self.event_emit_accum_sec = 0.0;
        self.pack_rgba();
        self.dirty_gpu = true;
    }

    /// Returns total simulated water volume in cubic meters.
    #[must_use]
    pub fn total_water_volume(&self) -> f32 {
        let cell_area = self.cell_dx * self.cell_dz;
        self.height.iter().sum::<f32>() * cell_area
    }

    /// Captures obstacle/terrain elevation into `bed_height` from scene node world bounds,
    /// skipping self, water surfaces, and `skip_shallow_water` nodes.
    pub fn capture_gis_depth_from_bounds(&mut self, bounds: &[(String, NodeWorldBounds, bool)]) {
        self.bed_height.fill(0.0);
        let half_w = self.sim_width * 0.5;
        let half_l = self.sim_length * 0.5;
        let min_wx = self.world_center.x - half_w;
        let min_wz = self.world_center.z - half_l;

        for (id, b, skip) in bounds {
            if *skip
                || id == &self.node_id
                || !b.center.iter().all(|v| v.is_finite())
                || !b.size.iter().all(|v| v.is_finite())
            {
                continue;
            }
            let b_min_x = b.center[0] - b.size[0].abs() * 0.5;
            let b_max_x = b.center[0] + b.size[0].abs() * 0.5;
            let b_min_z = b.center[2] - b.size[2].abs() * 0.5;
            let b_max_z = b.center[2] + b.size[2].abs() * 0.5;
            let b_min_y = b.center[1] - b.size[1].abs() * 0.5;
            let b_top_y = b.center[1] + b.size[1].abs() * 0.5;
            // Elevated overhead spans (bridges/arches whose underside clears the basin floor)
            // do not stamp a solid curtain blocking flow underneath (`DEF-TWIN-15`).
            let overhang_clearance = (self.max_transparent_depth * 0.25).clamp(0.8, 3.0);
            if (b_min_y - self.world_center.y) > overhang_clearance {
                continue;
            }
            let rel_top = (b_top_y - self.world_center.y).clamp(0.0, self.max_transparent_depth);
            if rel_top <= 0.01 {
                continue;
            }

            let ix0 = (((b_min_x - min_wx) / self.cell_dx).floor() as isize)
                .clamp(0, self.nx as isize - 1) as usize;
            let ix1 = (((b_max_x - min_wx) / self.cell_dx).ceil() as isize)
                .clamp(0, self.nx as isize - 1) as usize;
            let iz0 = (((b_min_z - min_wz) / self.cell_dz).floor() as isize)
                .clamp(0, self.nz as isize - 1) as usize;
            let iz1 = (((b_max_z - min_wz) / self.cell_dz).ceil() as isize)
                .clamp(0, self.nz as isize - 1) as usize;

            if b_max_x < min_wx
                || b_min_x > min_wx + self.sim_width
                || b_max_z < min_wz
                || b_min_z > min_wz + self.sim_length
            {
                continue;
            }

            for z in iz0..=iz1 {
                let row = z * self.nx;
                for x in ix0..=ix1 {
                    let idx = row + x;
                    self.bed_height[idx] = self.bed_height[idx].max(rel_top);
                }
            }
        }
        self.last_bounds_count = bounds.len();
        self.needs_depth_capture = false;
        self.dirty_gpu = true;
    }

    /// Rasterizes world-space obstacle mesh triangles into `bed_height` using exact 2D XZ
    /// barycentric interpolation so sloped ramps/roofs/stairs produce smooth bed gradients instead
    /// of flat AABB bricks, while skipping elevated overhead spans (bridges/arches) whose lowest
    /// vertex clears the overhang threshold so water flows underneath (`DEF-TWIN-15`).
    pub fn rasterize_mesh_into_bed_height(
        &mut self,
        mesh: &Mesh,
        mesh_world_affine: bevy::math::Affine3A,
        sim_inv_affine: bevy::math::Affine3A,
    ) -> bool {
        let Some(VertexAttributeValues::Float32x3(positions)) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            return false;
        };
        if positions.len() < 3 {
            return false;
        }
        let raw_tri_count = match mesh.indices() {
            Some(Indices::U16(idx)) => idx.len() / 3,
            Some(Indices::U32(idx)) => idx.len() / 3,
            None => positions.len() / 3,
        };
        if raw_tri_count == 0 {
            return false;
        }
        const MAX_RASTER_TRIS: usize = 8_192;
        let stride = (raw_tri_count / MAX_RASTER_TRIS).max(1);
        let half_w = self.sim_width * 0.5;
        let half_l = self.sim_length * 0.5;
        let overhang_clearance = (self.max_transparent_depth * 0.25).clamp(0.8, 3.0);
        let mesh_to_sim = sim_inv_affine * mesh_world_affine;

        let mut rasterize_tri = |i0: usize, i1: usize, i2: usize| {
            let (Some(p0), Some(p1), Some(p2)) =
                (positions.get(i0), positions.get(i1), positions.get(i2))
            else {
                return;
            };
            let v0 = mesh_to_sim.transform_point3(Vec3::from_array(*p0));
            let v1 = mesh_to_sim.transform_point3(Vec3::from_array(*p1));
            let v2 = mesh_to_sim.transform_point3(Vec3::from_array(*p2));
            if !v0.is_finite() || !v1.is_finite() || !v2.is_finite() {
                return;
            }
            let min_y = v0.y.min(v1.y).min(v2.y);
            let max_y = v0.y.max(v1.y).max(v2.y);
            if max_y <= 0.01 || min_y > overhang_clearance {
                return;
            }
            let min_x = v0.x.min(v1.x).min(v2.x);
            let max_x = v0.x.max(v1.x).max(v2.x);
            let min_z = v0.z.min(v1.z).min(v2.z);
            let max_z = v0.z.max(v1.z).max(v2.z);
            if max_x < -half_w || min_x > half_w || max_z < -half_l || min_z > half_l {
                return;
            }

            let ix0 = (((min_x + half_w) / self.cell_dx).floor() as isize)
                .clamp(0, self.nx as isize - 1) as usize;
            let ix1 = (((max_x + half_w) / self.cell_dx).ceil() as isize)
                .clamp(0, self.nx as isize - 1) as usize;
            let iz0 = (((min_z + half_l) / self.cell_dz).floor() as isize)
                .clamp(0, self.nz as isize - 1) as usize;
            let iz1 = (((max_z + half_l) / self.cell_dz).ceil() as isize)
                .clamp(0, self.nz as isize - 1) as usize;

            let denom = (v1.z - v2.z) * (v0.x - v2.x) + (v2.x - v1.x) * (v0.z - v2.z);
            if denom.abs() < 1e-6 {
                // Vertical wall / degenerate XZ projection: project onto the longest 2D XZ edge
                // so diagonal rotated walls only stamp cells they actually intersect (not the whole AABB).
                let wall_h = max_y.clamp(0.0, self.max_transparent_depth);
                let p0 = Vec2::new(v0.x, v0.z);
                let p1 = Vec2::new(v1.x, v1.z);
                let p2 = Vec2::new(v2.x, v2.z);
                let d01 = p0.distance_squared(p1);
                let d12 = p1.distance_squared(p2);
                let d20 = p2.distance_squared(p0);
                let (seg_a, seg_b) = if d01 >= d12 && d01 >= d20 {
                    (p0, p1)
                } else if d12 >= d20 {
                    (p1, p2)
                } else {
                    (p2, p0)
                };
                let seg = seg_b - seg_a;
                let seg_len_sq = seg.length_squared();
                let max_dist = 0.55 * self.cell_dx.hypot(self.cell_dz);
                let max_dist_sq = max_dist * max_dist;
                for z in iz0..=iz1 {
                    let cz = -half_l + (z as f32 + 0.5) * self.cell_dz;
                    let row = z * self.nx;
                    for x in ix0..=ix1 {
                        let cx = -half_w + (x as f32 + 0.5) * self.cell_dx;
                        let pt = Vec2::new(cx, cz);
                        let t = if seg_len_sq > 1e-8 {
                            ((pt - seg_a).dot(seg) / seg_len_sq).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        let closest = seg_a + seg * t;
                        if pt.distance_squared(closest) <= max_dist_sq {
                            let idx = row + x;
                            self.bed_height[idx] = self.bed_height[idx].max(wall_h);
                        }
                    }
                }
                return;
            }
            let inv_denom = 1.0 / denom;
            for z in iz0..=iz1 {
                let cz = -half_l + (z as f32 + 0.5) * self.cell_dz;
                let row = z * self.nx;
                for x in ix0..=ix1 {
                    let cx = -half_w + (x as f32 + 0.5) * self.cell_dx;
                    let w0 =
                        ((v1.z - v2.z) * (cx - v2.x) + (v2.x - v1.x) * (cz - v2.z)) * inv_denom;
                    let w1 =
                        ((v2.z - v0.z) * (cx - v2.x) + (v0.x - v2.x) * (cz - v2.z)) * inv_denom;
                    let w2 = 1.0 - w0 - w1;
                    if w0 >= -1e-3 && w1 >= -1e-3 && w2 >= -1e-3 {
                        let h = (w0 * v0.y + w1 * v1.y + w2 * v2.y)
                            .clamp(0.0, self.max_transparent_depth);
                        if h > 0.01 {
                            let idx = row + x;
                            self.bed_height[idx] = self.bed_height[idx].max(h);
                        }
                    }
                }
            }
        };

        match mesh.indices() {
            Some(Indices::U16(idx)) => {
                for t in (0..raw_tri_count).step_by(stride) {
                    rasterize_tri(
                        usize::from(idx[t * 3]),
                        usize::from(idx[t * 3 + 1]),
                        usize::from(idx[t * 3 + 2]),
                    );
                }
            }
            Some(Indices::U32(idx)) => {
                for t in (0..raw_tri_count).step_by(stride) {
                    rasterize_tri(
                        idx[t * 3] as usize,
                        idx[t * 3 + 1] as usize,
                        idx[t * 3 + 2] as usize,
                    );
                }
            }
            None => {
                for t in (0..raw_tri_count).step_by(stride) {
                    rasterize_tri(t * 3, t * 3 + 1, t * 3 + 2);
                }
            }
        }
        self.dirty_gpu = true;
        true
    }

    /// Advances the 2D shallow-water heightfield simulation by `dt_sec` when `running == true`.
    pub fn step(&mut self, dt_sec: f32) {
        if !self.running
            || !dt_sec.is_finite()
            || !self.update_speed.is_finite()
            || dt_sec <= 0.0
            || self.update_speed <= 0.0
        {
            return;
        }

        let total_dt = (dt_sec * self.update_speed).clamp(0.0, 0.12);
        let min_dx = self.cell_dx.min(self.cell_dz).max(0.1);
        let max_cfl_dt = (min_dx / 8.0).clamp(0.004, 0.03);
        let substeps = ((total_dt / max_cfl_dt).ceil() as usize).clamp(1, 6);
        let dt = total_dt / substeps as f32;
        let gravity = 9.81_f32;
        let half_w = self.sim_width * 0.5;
        let half_l = self.sim_length * 0.5;

        for _ in 0..substeps {
            // 1. Outflow emitter injection.
            for (em_idx, emitter) in self.outflow_points.iter().enumerate() {
                let (ignore_y, rise_height) = self
                    .emitter_overrides
                    .get(em_idx)
                    .copied()
                    .unwrap_or((false, 0.01));
                if (!ignore_y && (!emitter.flow_rate.is_finite() || emitter.flow_rate <= 0.0))
                    || !emitter.radius.is_finite()
                    || !emitter.position.iter().all(|v| v.is_finite())
                {
                    continue;
                }
                let radius = emitter
                    .radius
                    .abs()
                    .clamp(0.25, self.sim_width.max(self.sim_length));
                let ex = emitter.position[0] + half_w;
                let ez = emitter.position[2] + half_l;
                let ix0 = (((ex - radius) / self.cell_dx).floor() as isize)
                    .clamp(0, self.nx as isize - 1) as usize;
                let ix1 = (((ex + radius) / self.cell_dx).ceil() as isize)
                    .clamp(0, self.nx as isize - 1) as usize;
                let iz0 = (((ez - radius) / self.cell_dz).floor() as isize)
                    .clamp(0, self.nz as isize - 1) as usize;
                let iz1 = (((ez + radius) / self.cell_dz).ceil() as isize)
                    .clamp(0, self.nz as isize - 1) as usize;
                let area = std::f32::consts::PI * radius * radius;
                let safe_flow = if emitter.flow_rate.is_finite() && emitter.flow_rate > 0.0 {
                    emitter.flow_rate
                } else {
                    0.0
                };
                let add_rate = (safe_flow / area.max(0.25)) * dt;
                let safe_rise = if rise_height.is_finite() {
                    rise_height.clamp(0.0, self.max_transparent_depth)
                } else {
                    0.01
                };

                for z in iz0..=iz1 {
                    let cz = (z as f32 + 0.5) * self.cell_dz;
                    let dz = cz - ez;
                    for x in ix0..=ix1 {
                        let cx = (x as f32 + 0.5) * self.cell_dx;
                        let dx = cx - ex;
                        let dist_sq = dx * dx + dz * dz;
                        if dist_sq <= radius * radius {
                            let falloff = 1.0 - (dist_sq.sqrt() / radius);
                            let idx = z * self.nx + x;
                            let next_h = if ignore_y {
                                let step_add = (safe_rise * dt * 10.0).max(add_rate);
                                (self.height[idx] + step_add * (0.4 + 0.6 * falloff))
                                    .max(safe_rise * falloff)
                            } else {
                                self.height[idx] + add_rate * (0.4 + 0.6 * falloff)
                            };
                            self.height[idx] = next_h.clamp(0.0, self.max_transparent_depth);
                            let dist = dist_sq.sqrt().max(0.1);
                            self.vel_x[idx] += (dx / dist) * 0.35 * falloff * dt;
                            self.vel_z[idx] += (dz / dist) * 0.35 * falloff * dt;
                        }
                    }
                }
            }

            // 2. Momentum update (pressure gradient from surface elevation eta = bed + h).
            for z in 0..self.nz {
                let row = z * self.nx;
                for x in 0..self.nx {
                    let idx = row + x;
                    let h = self.height[idx];
                    if h <= 1e-4 {
                        self.vel_x[idx] *= 0.85;
                        self.vel_z[idx] *= 0.85;
                        continue;
                    }
                    let eta_c = self.bed_height[idx] + h;
                    let eta_r = if x + 1 < self.nx {
                        self.bed_height[idx + 1] + self.height[idx + 1]
                    } else {
                        eta_c
                    };
                    let eta_l = if x > 0 {
                        self.bed_height[idx - 1] + self.height[idx - 1]
                    } else {
                        eta_c
                    };
                    let eta_d = if z + 1 < self.nz {
                        self.bed_height[idx + self.nx] + self.height[idx + self.nx]
                    } else {
                        eta_c
                    };
                    let eta_u = if z > 0 {
                        self.bed_height[idx - self.nx] + self.height[idx - self.nx]
                    } else {
                        eta_c
                    };

                    let grad_x = (eta_r - eta_l) / (2.0 * self.cell_dx);
                    let grad_z = (eta_d - eta_u) / (2.0 * self.cell_dz);
                    let damp = 0.985_f32;
                    let max_v = (min_dx / dt.max(1e-4)) * 0.45;
                    self.vel_x[idx] =
                        ((self.vel_x[idx] - gravity * grad_x * dt) * damp).clamp(-max_v, max_v);
                    self.vel_z[idx] =
                        ((self.vel_z[idx] - gravity * grad_z * dt) * damp).clamp(-max_v, max_v);
                }
            }

            // 3. Conservative flux-based height integration + absorbing boundaries.
            let mut next_h = self.height.clone();
            for z in 0..self.nz {
                let row = z * self.nx;
                for x in 0..self.nx {
                    let idx = row + x;
                    let h = self.height[idx];
                    if h <= 1e-5 {
                        continue;
                    }
                    let vx = self.vel_x[idx];
                    let vz = self.vel_z[idx];

                    let out_x = if vx > 0.0 && x + 1 < self.nx {
                        let flux = (h * (vx * dt / self.cell_dx)).min(h * 0.45);
                        next_h[idx] -= flux;
                        next_h[idx + 1] += flux;
                        flux
                    } else if vx < 0.0 && x > 0 {
                        let flux = (h * ((-vx) * dt / self.cell_dx)).min(h * 0.45);
                        next_h[idx] -= flux;
                        next_h[idx - 1] += flux;
                        flux
                    } else {
                        0.0
                    };

                    let remain = (h - out_x).max(0.0);
                    if vz > 0.0 && z + 1 < self.nz {
                        let flux = (remain * (vz * dt / self.cell_dz)).min(remain * 0.45);
                        next_h[idx] -= flux;
                        next_h[idx + self.nx] += flux;
                    } else if vz < 0.0 && z > 0 {
                        let flux = (remain * ((-vz) * dt / self.cell_dz)).min(remain * 0.45);
                        next_h[idx] -= flux;
                        next_h[idx - self.nx] += flux;
                    }
                }
            }

            // Boundary absorption & foam update.
            for z in 0..self.nz {
                let row = z * self.nx;
                let is_border_z = z == 0 || z + 1 == self.nz;
                for x in 0..self.nx {
                    let idx = row + x;
                    let is_border = is_border_z || x == 0 || x + 1 == self.nx;
                    let h = next_h[idx].clamp(0.0, self.max_transparent_depth);
                    self.height[idx] = if is_border { h * 0.96 } else { h };

                    if self.foam_enabled {
                        let speed = (self.vel_x[idx].powi(2) + self.vel_z[idx].powi(2)).sqrt();
                        // Restrict foam to thin advancing wavefronts and fast turbulent splashes
                        // so calm deep interiors remain clear teal rather than saturating to white.
                        let shore_foam = if self.height[idx] > 0.008 && self.height[idx] < 0.16 {
                            ((speed - 0.28) * 0.72).clamp(0.0, 0.58)
                        } else {
                            ((speed - 0.95) * 0.35).clamp(0.0, 0.45)
                        };
                        self.foam[idx] = (self.foam[idx] * 0.87 + shore_foam * 0.18 * dt * 10.0)
                            .clamp(0.0, 0.62);
                    } else {
                        self.foam[idx] = 0.0;
                    }
                }
            }
        }

        self.update_count = self.update_count.saturating_add(1);
        self.pack_rgba();
        self.dirty_gpu = true;
    }

    fn pack_rgba(&mut self) {
        let inv_depth = 1.0 / self.max_transparent_depth.max(0.2);
        for i in 0..(self.nx * self.nz) {
            let h_norm = (self.height[i] * inv_depth).clamp(0.0, 1.0);
            let vx_norm = (self.vel_x[i] * 0.25 + 0.5).clamp(0.0, 1.0);
            let vz_norm = (self.vel_z[i] * 0.25 + 0.5).clamp(0.0, 1.0);
            let f_norm = self.foam[i].clamp(0.0, 1.0);
            let base = i * 4;
            self.rgba_scratch[base] = (h_norm * 255.0).round() as u8;
            self.rgba_scratch[base + 1] = (vx_norm * 255.0).round() as u8;
            self.rgba_scratch[base + 2] = (vz_norm * 255.0).round() as u8;
            self.rgba_scratch[base + 3] = (f_norm * 255.0).round() as u8;
        }
    }

    /// Constructs the initial subdivided water basin [`Mesh`].
    #[must_use]
    pub fn build_mesh(&self) -> Mesh {
        let cols = self.nx;
        let rows = self.nz;
        let vert_count = cols * rows;
        let mut positions = Vec::with_capacity(vert_count);
        let mut normals = Vec::with_capacity(vert_count);
        let mut uv0 = Vec::with_capacity(vert_count);

        for z in 0..rows {
            let v = z as f32 / (rows - 1).max(1) as f32;
            let pz = (v - 0.5) * self.sim_length;
            for x in 0..cols {
                let u = x as f32 / (cols - 1).max(1) as f32;
                let px = (u - 0.5) * self.sim_width;
                let idx = z * cols + x;
                let y = if self.height[idx] > 0.002 {
                    self.bed_height[idx] + self.height[idx]
                } else {
                    self.bed_height[idx]
                };
                positions.push([px, y, pz]);
                normals.push([0.0, 1.0, 0.0]);
                uv0.push([u, v]);
            }
        }

        let mut indices = Vec::with_capacity((cols - 1) * (rows - 1) * 6);
        for z in 0..(rows - 1) {
            for x in 0..(cols - 1) {
                let i0 = (z * cols + x) as u32;
                let i1 = i0 + 1;
                let i2 = ((z + 1) * cols + x) as u32;
                let i3 = i2 + 1;
                indices.extend_from_slice(&[i0, i2, i1, i1, i2, i3]);
            }
        }

        let mut mesh = Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        );
        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
        mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
        mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uv0);
        mesh.insert_indices(Indices::U32(indices));
        mesh.compute_normals();
        mesh
    }

    /// Updates an existing [`Mesh`] vertex Y positions and recomputes normals in place.
    pub fn apply_to_mesh(&self, mesh: &mut Mesh) {
        if let Some(VertexAttributeValues::Float32x3(positions)) =
            mesh.attribute_mut(Mesh::ATTRIBUTE_POSITION)
            && positions.len() == self.nx * self.nz
        {
            for (i, pos) in positions.iter_mut().enumerate() {
                pos[1] = if self.height[i] > 0.002 {
                    self.bed_height[i] + self.height[i]
                } else {
                    self.bed_height[i]
                };
            }
            mesh.compute_normals();
        }
    }
}

struct ResolvedShallowWaterProps {
    sim_width: f32,
    sim_length: f32,
    precision: f32,
    update_speed: f32,
    running: bool,
    foam_enabled: bool,
    refraction_color: String,
    scatter_color: String,
    max_transparent_depth: f32,
    outflow_points: Vec<TwinOutflowPoint>,
    emitter_overrides: Vec<(bool, f32)>,
    water_spec: WaterUpgradeSpec,
    base_standard: StandardMaterial,
    only_at_night: bool,
    heatmap_max_speed: f32,
    heatmap_start_rgb: [f32; 3],
    heatmap_end_rgb: [f32; 3],
    reset_tick: i64,
    gis_capture_tick: i64,
}

fn read_shallow_tick(node: &digitaltwin_scene::TwinSceneNode, keys: &[&str]) -> i64 {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                digitaltwin_scene::TwinPropValue::Int(i) => return *i,
                digitaltwin_scene::TwinPropValue::Float(f) if f.is_finite() => return *f as i64,
                _ => {}
            }
        }
    }
    0
}

fn read_emitter_overrides(node: &digitaltwin_scene::TwinSceneNode) -> Vec<(bool, f32)> {
    match node.extra_props.get("emitterRiseHeights") {
        Some(digitaltwin_scene::TwinPropValue::FloatList(vals)) => vals
            .iter()
            .map(|&v| {
                let f = v as f32;
                if f.is_finite() && f >= 0.0 {
                    (true, f.clamp(0.0, 200.0))
                } else {
                    (false, 0.01)
                }
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn resolve_shallow_water_props(
    ctx: &NodeSpawnContext<'_, '_, '_>,
) -> Option<ResolvedShallowWaterProps> {
    let TwinNodePayload::ShallowWater {
        sim_width,
        sim_length,
        precision,
        update_speed,
        running,
        refraction_color,
        scatter_color,
        max_transparent_depth,
        foam_enabled,
        outflow_points,
    } = ctx.node.payload.as_ref()?
    else {
        return None;
    };

    let mat_def = ctx
        .node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id).copied());
    let bound_water_cfg = mat_def.and_then(|m| m.water.as_ref());
    let resolved_foam_enabled = bound_water_cfg.map_or(*foam_enabled, |w| w.foam_enabled);
    let resolved_refraction_color = bound_water_cfg
        .map(|w| w.refraction_color.trim())
        .filter(|s| !s.is_empty())
        .map_or_else(|| refraction_color.clone(), str::to_owned);
    let resolved_scatter_color = bound_water_cfg
        .map(|w| w.scatter_color.trim())
        .filter(|s| !s.is_empty())
        .map_or_else(|| scatter_color.clone(), str::to_owned);
    let resolved_max_depth = bound_water_cfg
        .map(|w| w.max_transparent_depth)
        .filter(|d| d.is_finite() && *d > 0.0)
        .unwrap_or(*max_transparent_depth);

    let mut spec = if mat_def.is_some() {
        WaterUpgradeSpec::from_material_def(
            mat_def,
            ctx.node,
            TwinWaterKind::Lake,
            TwinWaterWaveKind::Gerstner,
            1.0,
            ctx.is_night,
        )
    } else {
        WaterUpgradeSpec {
            config: TwinWaterMaterialConfig {
                refraction_color: resolved_refraction_color.clone(),
                scatter_color: resolved_scatter_color.clone(),
                max_transparent_depth: resolved_max_depth,
                foam_enabled: resolved_foam_enabled,
                ..TwinWaterMaterialConfig::default()
            },
            water_kind: TwinWaterKind::Lake,
            wave_kind: TwinWaterWaveKind::Gerstner,
            ssr_thickness: 1.0,
            only_at_night: crate::materials::water::is_water_only_at_night(ctx.node),
            is_night: ctx.is_night,
            opacity: ctx.node.opacity,
            node_visible: ctx.node.visible,
            ..WaterUpgradeSpec::default()
        }
    };
    spec.config.foam_enabled = resolved_foam_enabled;
    spec.config.foam_width = if resolved_foam_enabled {
        spec.config.foam_width.max(0.85)
    } else {
        0.0
    };
    spec.config.anim_speed = *update_speed;
    spec.config.depth_alpha_factor = spec.config.depth_alpha_factor.clamp(0.4, 0.95);
    spec.config.refraction_color = resolved_refraction_color.clone();
    spec.config.scatter_color = resolved_scatter_color.clone();
    spec.config.max_transparent_depth = resolved_max_depth;
    let only_at_night = spec.only_at_night;

    let mut base_standard = build_water_standard_material(&spec, ctx.binary_hub);
    base_standard.depth_bias = 2.0;
    if let Some(c) = parse_hex_color(&resolved_refraction_color) {
        let alpha = if ctx.node.opacity.is_finite() {
            (0.65 * ctx.node.opacity).clamp(0.15, 0.92)
        } else {
            0.65
        };
        base_standard.base_color = c.with_alpha(alpha);
    }

    let hm_enabled = matches!(
        ctx.node
            .extra_props
            .get("heatmap-enabled")
            .or_else(|| ctx.node.extra_props.get("heatmapEnabled")),
        Some(digitaltwin_scene::TwinPropValue::Bool(true))
    );
    let mut heatmap_max_speed = 0.0_f32;
    let mut heatmap_start_rgb = [0.02_f32, 0.65, 0.85];
    let mut heatmap_end_rgb = [0.92_f32, 0.12, 0.12];
    if hm_enabled {
        heatmap_max_speed = ctx
            .node
            .extra_props
            .get("heatmap-max-speed")
            .or_else(|| ctx.node.extra_props.get("heatmapMaxSpeed"))
            .and_then(|v| match v {
                digitaltwin_scene::TwinPropValue::Float(f) if f.is_finite() => Some(*f as f32),
                digitaltwin_scene::TwinPropValue::Int(i) => Some(*i as f32),
                _ => None,
            })
            .unwrap_or(1.0)
            .clamp(0.1, 50.0);
        if let Some(digitaltwin_scene::TwinPropValue::Str(hex)) = ctx
            .node
            .extra_props
            .get("heatmap-start-color")
            .or_else(|| ctx.node.extra_props.get("heatmapStartColor"))
            && let Some(c) = parse_hex_color(hex)
        {
            let lin = c.to_linear();
            heatmap_start_rgb = [lin.red, lin.green, lin.blue];
        }
        if let Some(digitaltwin_scene::TwinPropValue::Str(hex)) = ctx
            .node
            .extra_props
            .get("heatmap-end-color")
            .or_else(|| ctx.node.extra_props.get("heatmapEndColor"))
            && let Some(c) = parse_hex_color(hex)
        {
            let lin = c.to_linear();
            heatmap_end_rgb = [lin.red, lin.green, lin.blue];
        }
    }

    let reset_tick = read_shallow_tick(ctx.node, &["resetTick", "shallowResetRevision"]);
    let gis_capture_tick = read_shallow_tick(ctx.node, &["gisDepthCapturedTick", "gisCaptureTick"]);
    let emitter_overrides = read_emitter_overrides(ctx.node);

    Some(ResolvedShallowWaterProps {
        sim_width: *sim_width,
        sim_length: *sim_length,
        precision: *precision,
        update_speed: *update_speed,
        running: *running,
        foam_enabled: resolved_foam_enabled,
        refraction_color: resolved_refraction_color,
        scatter_color: resolved_scatter_color,
        max_transparent_depth: resolved_max_depth,
        outflow_points: outflow_points.clone(),
        emitter_overrides,
        water_spec: spec,
        base_standard,
        only_at_night,
        heatmap_max_speed,
        heatmap_start_rgb,
        heatmap_end_rgb,
        reset_tick,
        gis_capture_tick,
    })
}

fn sanitize_shallow_scale(raw: [f32; 3]) -> Vec3 {
    Vec3::new(
        if raw[0].is_finite() && raw[0].abs() > 1e-4 {
            raw[0]
        } else {
            1.0
        },
        if raw[1].is_finite() && raw[1].abs() > 1e-4 {
            raw[1]
        } else {
            1.0
        },
        if raw[2].is_finite() && raw[2].abs() > 1e-4 {
            raw[2]
        } else {
            1.0
        },
    )
}

fn compute_shallow_water_world_bounds(
    sim_width: f32,
    sim_length: f32,
    max_depth: f32,
    global_affine: bevy::math::Affine3A,
) -> NodeWorldBounds {
    let sw_local_aabb = bevy::camera::primitives::Aabb::from_min_max(
        Vec3::new(
            -0.5 * sim_width.abs().max(1.0),
            -0.5 * max_depth.abs().max(0.5),
            -0.5 * sim_length.abs().max(1.0),
        ),
        Vec3::new(
            0.5 * sim_width.abs().max(1.0),
            0.5 * max_depth.abs().max(0.5),
            0.5 * sim_length.abs().max(1.0),
        ),
    );
    let mut sw_bounds =
        super::terrain::compute_world_bounds_from_aabb(&sw_local_aabb, global_affine);
    sw_bounds.size[1] = sw_bounds.size[1].max(0.5);
    sw_bounds
}

/// Spawns a `TwinNodeKind::ShallowWater` basin entity with live heightfield simulation state.
pub fn spawn_shallow_water_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(resolved) = resolve_shallow_water_props(ctx) else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let std_handle = ctx.materials.add(resolved.base_standard.clone());

    let mut sim = ShallowWaterSimState::new(
        ctx.slot,
        ctx.node.id.clone(),
        resolved.sim_width,
        resolved.sim_length,
        resolved.precision,
        resolved.update_speed,
        resolved.running,
        resolved.foam_enabled,
        resolved.refraction_color,
        resolved.scatter_color,
        resolved.max_transparent_depth,
        resolved.outflow_points,
        ctx.world_transform.translation,
        Handle::default(),
        resolved.base_standard,
    );
    sim.only_at_night = resolved.only_at_night;
    sim.water_spec = resolved.water_spec;
    sim.heatmap_max_speed = resolved.heatmap_max_speed;
    sim.heatmap_start_rgb = resolved.heatmap_start_rgb;
    sim.heatmap_end_rgb = resolved.heatmap_end_rgb;
    sim.reset_tick = resolved.reset_tick;
    sim.last_gis_capture_tick = resolved.gis_capture_tick;
    sim.emitter_overrides = resolved.emitter_overrides;

    let restored = ctx
        .visual_registry
        .get_shallow_water_snapshot(ctx.slot, &ctx.node.id)
        .filter(|snap| {
            snap.reset_tick == resolved.reset_tick
                && snap.nx == sim.nx
                && snap.nz == sim.nz
                && (snap.sim_width - sim.sim_width).abs() < 1e-3
                && (snap.sim_length - sim.sim_length).abs() < 1e-3
                && snap.height.len() == sim.height.len()
        })
        .cloned();
    if let Some(snap) = restored {
        sim.height = snap.height;
        sim.bed_height = snap.bed_height;
        sim.vel_x = snap.vel_x;
        sim.vel_z = snap.vel_z;
        sim.foam = snap.foam;
        sim.update_count = snap.update_count;
        sim.last_reported_update_count = snap.last_reported_update_count;
        sim.needs_depth_capture = false;
        sim.pack_rgba();
        sim.dirty_gpu = true;
    } else {
        ctx.visual_registry
            .remove_shallow_water_snapshot(ctx.slot, &ctx.node.id);
        if resolved.running && !sim.outflow_points.is_empty() && resolved.reset_tick <= 0 {
            for _ in 0..16 {
                sim.step(0.04);
            }
        }
        sim.last_reported_update_count = u64::MAX;
    }
    let mesh_handle = ctx.meshes.add(sim.build_mesh());
    sim.mesh_handle = mesh_handle.clone();

    let scale = sanitize_shallow_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = scale;
    let extra_scale = if (ctx.local_transform.scale - Vec3::ONE).length_squared() < 1e-6 {
        scale
    } else {
        Vec3::ONE
    };
    let initial_global_affine =
        ctx.world_transform.compute_affine() * bevy::math::Affine3A::from_scale(extra_scale);
    let initial_global_tf = GlobalTransform::from(initial_global_affine);

    let visible = if resolved.only_at_night && !ctx.is_night {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_handle),
        MeshMaterial3d(std_handle.clone()),
        local_transform,
        initial_global_tf,
        visible,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        sim,
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    }
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let entity = ecmd.id();

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, std_handle);
    let sw_bounds = compute_shallow_water_world_bounds(
        resolved.sim_width,
        resolved.sim_length,
        resolved.max_transparent_depth,
        initial_global_affine,
    );
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, sw_bounds);

    NodeSpawnOutcome::Handled
}

/// Queues a zero-despawn in-place update for an existing `ShallowWater` entity, preserving active
/// fluid simulation height/velocity fields across play/pause, emitter, heatmap, and material edits.
pub fn queue_shallow_water_in_place_update(
    entity: Entity,
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
) -> bool {
    let Some(resolved) = resolve_shallow_water_props(ctx) else {
        return false;
    };

    let scale = sanitize_shallow_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = scale;
    let extra_scale = if (ctx.local_transform.scale - Vec3::ONE).length_squared() < 1e-6 {
        scale
    } else {
        Vec3::ONE
    };
    let global_affine =
        ctx.world_transform.compute_affine() * bevy::math::Affine3A::from_scale(extra_scale);
    let visible = if !ctx.node.visible || (resolved.only_at_night && !ctx.is_night) {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };

    let mut ecmd = ctx.commands.entity(entity);
    ecmd.insert((
        local_transform,
        visible,
        PendingShallowWaterInPlaceUpdate {
            sim_width: resolved.sim_width,
            sim_length: resolved.sim_length,
            precision: resolved.precision,
            update_speed: resolved.update_speed,
            running: resolved.running,
            foam_enabled: resolved.foam_enabled,
            refraction_color: resolved.refraction_color,
            scatter_color: resolved.scatter_color,
            max_transparent_depth: resolved.max_transparent_depth,
            outflow_points: resolved.outflow_points,
            emitter_overrides: resolved.emitter_overrides,
            water_spec: resolved.water_spec,
            base_standard: resolved.base_standard,
            only_at_night: resolved.only_at_night,
            heatmap_max_speed: resolved.heatmap_max_speed,
            heatmap_start_rgb: resolved.heatmap_start_rgb,
            heatmap_end_rgb: resolved.heatmap_end_rgb,
            reset_tick: resolved.reset_tick,
            gis_capture_tick: resolved.gis_capture_tick,
        },
    ));
    if should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    } else {
        ecmd.remove::<NotShadowCaster>();
    }
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    } else {
        ecmd.remove::<NotShadowReceiver>();
    }

    let sw_bounds = compute_shallow_water_world_bounds(
        resolved.sim_width,
        resolved.sim_length,
        resolved.max_transparent_depth,
        global_affine,
    );
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, sw_bounds);
    true
}

/// Grouped read-only obstacle & terrain queries for [`step_shallow_water_simulations`].
#[derive(SystemParam)]
#[allow(clippy::type_complexity)]
pub struct ShallowWaterObstacleQueries<'w, 's> {
    water_entities: Query<
        'w,
        's,
        &'static TwinSceneEntity,
        Or<(With<WaterSurfaceRuntime>, With<WaterAnimatedMaterial>)>,
    >,
    terrains: Query<
        'w,
        's,
        (
            Entity,
            &'static super::terrain::TerrainSurfaceRuntime,
            Option<&'static Transform>,
            Option<&'static GlobalTransform>,
            Option<&'static ChildOf>,
        ),
    >,
    gis_terrains: Query<
        'w,
        's,
        (
            Entity,
            &'static crate::gis::PendingGisTerrain,
            Option<&'static Transform>,
            Option<&'static GlobalTransform>,
            Option<&'static ChildOf>,
        ),
    >,
    obstacle_meshes: Query<
        'w,
        's,
        (
            Entity,
            &'static TwinSceneEntity,
            &'static Mesh3d,
            Option<&'static Transform>,
            Option<&'static GlobalTransform>,
            Option<&'static ChildOf>,
            Option<&'static Visibility>,
        ),
        (
            Without<ShallowWaterSimState>,
            Without<super::terrain::TerrainSurfaceRuntime>,
            Without<crate::gis::PendingGisTerrain>,
            Without<WaterSurfaceRuntime>,
            Without<WaterAnimatedMaterial>,
        ),
    >,
    ancestors: super::terrain::AncestorTransformQuery<'w, 's>,
}

/// Performs delayed GIS obstacle depth capture, GPU `Rgba8Unorm` heightfield allocation,
/// `WaterExtendedMaterial` upgrade, and per-frame SWE stepping in `PostUpdate`.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
pub fn step_shallow_water_simulations(
    mut commands: Commands,
    time: Option<Res<Time>>,
    mut visual_registry: Option<ResMut<NodeVisualRegistry>>,
    mut pending_events: Option<ResMut<Pending3dEvents>>,
    mut skip_registry: ResMut<ShallowWaterSkipRegistry>,
    std_materials: Option<Res<Assets<StandardMaterial>>>,
    shaders: Option<Res<Assets<Shader>>>,
    mut images: Option<ResMut<Assets<Image>>>,
    mut meshes: Option<ResMut<Assets<Mesh>>>,
    mut water_materials: Option<ResMut<Assets<WaterExtendedMaterial>>>,
    obstacles: ShallowWaterObstacleQueries<'_, '_>,
    mut sims: Query<(
        Entity,
        &mut ShallowWaterSimState,
        Option<&PendingShallowWaterInPlaceUpdate>,
        Option<&Transform>,
        Option<&GlobalTransform>,
        Option<&ChildOf>,
    )>,
) {
    let mut active_slots: Vec<usize> = Vec::new();
    for (_, sim, _, _, _, _) in &sims {
        if !active_slots.contains(&sim.slot) {
            active_slots.push(sim.slot);
        }
    }
    let added_skip = skip_registry.drain_pending_matching(
        std_materials.as_deref(),
        visual_registry.as_deref(),
        &active_slots,
    );
    let raw_dt = time.as_deref().map_or(0.016, Time::delta_secs);
    let dt = if raw_dt.is_finite() {
        raw_dt.clamp(0.0, 0.05)
    } else {
        0.0
    };

    let mut excluded_water_ids: HashSet<String> = HashSet::new();
    for twin in &obstacles.water_entities {
        excluded_water_ids.insert(twin.layer_id.clone());
    }

    for (entity, mut sim, pending_update, sim_tf, sim_gt, sim_child_of) in &mut sims {
        if let Some(pending) = pending_update {
            let resized = sim.resize_grid(pending.sim_width, pending.sim_length, pending.precision);
            if resized {
                if let Some(mesh_assets) = meshes.as_deref_mut()
                    && let Some(mut mesh) = mesh_assets.get_mut(&sim.mesh_handle)
                {
                    *mesh = sim.build_mesh();
                }
                if let Some(img_handle) = sim.height_image_handle.as_ref()
                    && let Some(img_assets) = images.as_deref_mut()
                    && let Some(mut img) = img_assets.get_mut(img_handle)
                {
                    *img = Image::new(
                        Extent3d {
                            width: sim.nx as u32,
                            height: sim.nz as u32,
                            depth_or_array_layers: 1,
                        },
                        TextureDimension::D2,
                        sim.rgba_scratch.clone(),
                        TextureFormat::Rgba8Unorm,
                        RenderAssetUsages::MAIN_WORLD | RenderAssetUsages::RENDER_WORLD,
                    );
                }
            }
            sim.update_speed = if pending.update_speed.is_finite() {
                pending.update_speed.clamp(0.0, 10.0)
            } else {
                1.0
            };
            sim.running = pending.running;
            sim.foam_enabled = pending.foam_enabled;
            sim.refraction_color = pending.refraction_color.clone();
            sim.scatter_color = pending.scatter_color.clone();
            sim.max_transparent_depth = if pending.max_transparent_depth.is_finite() {
                pending.max_transparent_depth.clamp(0.2, 200.0)
            } else {
                8.0
            };
            sim.outflow_points = pending.outflow_points.clone();
            sim.emitter_overrides = pending.emitter_overrides.clone();
            sim.only_at_night = pending.only_at_night;
            sim.heatmap_max_speed = pending.heatmap_max_speed;
            sim.heatmap_start_rgb = pending.heatmap_start_rgb;
            sim.heatmap_end_rgb = pending.heatmap_end_rgb;
            sim.water_spec = pending.water_spec.clone();
            sim.base_standard = pending.base_standard.clone();
            if pending.reset_tick != sim.reset_tick {
                sim.reset_tick = pending.reset_tick;
                sim.reset();
            }
            if pending.gis_capture_tick != sim.last_gis_capture_tick {
                sim.last_gis_capture_tick = pending.gis_capture_tick;
                sim.needs_depth_capture = true;
            }
            sim.pack_rgba();
            sim.dirty_gpu = true;

            if sim.material_upgraded
                && let Some(mat_handle) = sim.water_mat_handle.as_ref()
                && let Some(water_mats) = water_materials.as_deref_mut()
                && let Some(mut ext) = water_mats.get_mut(mat_handle)
            {
                let mut spec = sim.water_spec.clone();
                spec.config.foam_enabled = sim.foam_enabled;
                spec.config.foam_width = if sim.foam_enabled {
                    spec.config.foam_width.max(0.85)
                } else {
                    0.0
                };
                spec.config.anim_speed = sim.update_speed;
                spec.config.refraction_color = sim.refraction_color.clone();
                spec.config.scatter_color = sim.scatter_color.clone();
                spec.config.max_transparent_depth = sim.max_transparent_depth;
                spec.only_at_night = sim.only_at_night;
                apply_water_spec_to_extended_material(
                    &mut ext,
                    &spec,
                    sim.base_standard.clone(),
                    None,
                    sim.height_image_handle.clone(),
                    None,
                );
                ext.extension.uniforms.sun_dir_and_heatmap.w = sim.heatmap_max_speed;
                ext.extension.uniforms.heatmap_start_color = Vec4::new(
                    sim.heatmap_start_rgb[0],
                    sim.heatmap_start_rgb[1],
                    sim.heatmap_start_rgb[2],
                    ext.extension.uniforms.heatmap_start_color.w,
                );
                ext.extension.uniforms.heatmap_end_color = Vec4::new(
                    sim.heatmap_end_rgb[0],
                    sim.heatmap_end_rgb[1],
                    sim.heatmap_end_rgb[2],
                    0.0,
                );
                commands.entity(entity).insert(WaterAnimatedMaterial {
                    slot: sim.slot,
                    anim_speed: sim.update_speed,
                    only_at_night: sim.only_at_night,
                    node_visible: sim.water_spec.node_visible,
                });
            }
            commands
                .entity(entity)
                .remove::<PendingShallowWaterInPlaceUpdate>();
        }

        let sim_affine = if sim_tf.is_some() || sim_gt.is_some() {
            super::terrain::resolve_live_world_affine(
                entity,
                sim_tf,
                sim_gt,
                sim_child_of,
                &obstacles.ancestors,
            )
        } else {
            bevy::math::Affine3A::from_translation(sim.world_center)
        };
        let live_world_center = Vec3::from(sim_affine.translation);
        if live_world_center.is_finite()
            && sim.world_center.distance_squared(live_world_center) > 1e-8
        {
            sim.world_center = live_world_center;
            sim.needs_depth_capture = true;
        }
        if let Some(reg) = visual_registry.as_deref() {
            let snap = reg.slot_bounds_snapshot(sim.slot);
            let mut slot_terrain_revision: u64 = 0;
            for (t_ent, t, tf, gt, child_of) in &obstacles.terrains {
                if t.slot == sim.slot {
                    let t_affine = super::terrain::resolve_live_world_affine(
                        t_ent,
                        tf,
                        gt,
                        child_of,
                        &obstacles.ancestors,
                    );
                    slot_terrain_revision = slot_terrain_revision
                        .wrapping_mul(31)
                        .wrapping_add(t.mesh_revision);
                    slot_terrain_revision =
                        super::terrain::hash_affine3a(slot_terrain_revision, t_affine);
                }
            }
            for (gt_ent, gt_rt, tf, gt, child_of) in &obstacles.gis_terrains {
                if gt_rt.slot == sim.slot && gt_rt.node_visible {
                    let t_affine = super::terrain::resolve_live_world_affine(
                        gt_ent,
                        tf,
                        gt,
                        child_of,
                        &obstacles.ancestors,
                    );
                    slot_terrain_revision = slot_terrain_revision
                        .wrapping_mul(37)
                        .wrapping_add(gt_rt.mesh_revision);
                    slot_terrain_revision =
                        super::terrain::hash_affine3a(slot_terrain_revision, t_affine);
                }
            }
            if (!obstacles.terrains.is_empty() || !obstacles.gis_terrains.is_empty())
                && slot_terrain_revision != 0
            {
                slot_terrain_revision =
                    super::terrain::hash_affine3a(slot_terrain_revision, sim_affine);
            }
            if sim.needs_depth_capture
                || added_skip
                || snap.len() != sim.last_bounds_count
                || slot_terrain_revision != sim.last_terrain_revision
            {
                sim.last_terrain_revision = slot_terrain_revision;
                let mut terrain_ids: HashSet<&str> = HashSet::new();
                for (_, t, _, _, _) in &obstacles.terrains {
                    if t.slot == sim.slot {
                        terrain_ids.insert(t.node_id.as_str());
                    }
                }
                for (_, gt_rt, _, _, _) in &obstacles.gis_terrains {
                    if gt_rt.slot == sim.slot {
                        terrain_ids.insert(gt_rt.node_id.as_str());
                    }
                }

                // Identify obstacle nodes backed by CPU meshes so we rasterize exact triangle slopes
                // instead of stamping coarse flat AABB bricks (`DEF-TWIN-15`).
                let sim_det = sim_affine.matrix3.determinant();
                let can_raster_meshes =
                    meshes.is_some() && sim_det.is_finite() && sim_det.abs() >= 1e-18;
                let mut mesh_covered_ids: HashSet<String> = HashSet::new();
                if can_raster_meshes && let Some(mesh_assets) = meshes.as_deref() {
                    for (_, twin_ent, mesh3d, _, _, _, vis) in &obstacles.obstacle_meshes {
                        if twin_ent.slot != sim.slot
                            || twin_ent.layer_id == sim.node_id
                            || vis.is_some_and(|v| *v == Visibility::Hidden)
                            || excluded_water_ids.contains(&twin_ent.layer_id)
                            || skip_registry.is_excluded(&twin_ent.layer_id)
                            || terrain_ids.contains(twin_ent.layer_id.as_str())
                        {
                            continue;
                        }
                        if mesh_assets
                            .get(&mesh3d.0)
                            .and_then(|m| m.attribute(Mesh::ATTRIBUTE_POSITION))
                            .is_some()
                        {
                            mesh_covered_ids.insert(twin_ent.layer_id.clone());
                        }
                    }
                }

                let bounds: Vec<(String, NodeWorldBounds, bool)> = snap
                    .into_iter()
                    .map(|(id, b)| {
                        let skip = excluded_water_ids.contains(&id)
                            || skip_registry.is_excluded(&id)
                            || terrain_ids.contains(id.as_str())
                            || mesh_covered_ids.contains(&id);
                        (id, b, skip)
                    })
                    .collect();
                sim.capture_gis_depth_from_bounds(&bounds);

                // Rasterize actual obstacle mesh triangles + exact bilinear terrain heightfields.
                if let Some(mesh_assets) = meshes.as_deref()
                    && sim_det.is_finite()
                    && sim_det.abs() >= 1e-18
                {
                    let sim_inv = sim_affine.inverse();
                    let half_w = sim.sim_width * 0.5;
                    let half_l = sim.sim_length * 0.5;
                    for (obs_ent, twin_ent, mesh3d, tf, gt, child_of, vis) in
                        &obstacles.obstacle_meshes
                    {
                        if twin_ent.slot != sim.slot
                            || !mesh_covered_ids.contains(&twin_ent.layer_id)
                            || vis.is_some_and(|v| *v == Visibility::Hidden)
                        {
                            continue;
                        }
                        let Some(obs_mesh) = mesh_assets.get(&mesh3d.0) else {
                            continue;
                        };
                        let obs_affine = super::terrain::resolve_live_world_affine(
                            obs_ent,
                            tf,
                            gt,
                            child_of,
                            &obstacles.ancestors,
                        );
                        sim.rasterize_mesh_into_bed_height(obs_mesh, obs_affine, sim_inv);
                    }
                    for (t_ent, t, tf, gt, child_of) in &obstacles.terrains {
                        if t.slot != sim.slot {
                            continue;
                        }
                        let Some(t_mesh) = mesh_assets.get(&t.mesh_handle) else {
                            continue;
                        };
                        let t_affine = super::terrain::resolve_live_world_affine(
                            t_ent,
                            tf,
                            gt,
                            child_of,
                            &obstacles.ancestors,
                        );
                        for z in 0..sim.nz {
                            let lz = -half_l + (z as f32 + 0.5) * sim.cell_dz;
                            let row = z * sim.nx;
                            for x in 0..sim.nx {
                                let lx = -half_w + (x as f32 + 0.5) * sim.cell_dx;
                                let w_cell = sim_affine.transform_point3(Vec3::new(lx, 0.0, lz));
                                if let Some(wy) =
                                    super::terrain::sample_grid_mesh_world_height_affine(
                                        t_mesh,
                                        t_affine,
                                        t.width,
                                        t.height,
                                        t.current_subdivisions,
                                        w_cell.x,
                                        w_cell.z,
                                    )
                                {
                                    let local_bed = sim_inv
                                        .transform_point3(Vec3::new(w_cell.x, wy, w_cell.z))
                                        .y;
                                    if local_bed.is_finite() {
                                        let rel = local_bed.clamp(0.0, sim.max_transparent_depth);
                                        sim.bed_height[row + x] = sim.bed_height[row + x].max(rel);
                                    }
                                }
                            }
                        }
                    }
                    for (gt_ent, gt_rt, tf, gt, child_of) in &obstacles.gis_terrains {
                        if gt_rt.slot != sim.slot || !gt_rt.node_visible {
                            continue;
                        }
                        let Some(gt_mesh) = mesh_assets.get(&gt_rt.mesh_handle) else {
                            continue;
                        };
                        let t_affine = super::terrain::resolve_live_world_affine(
                            gt_ent,
                            tf,
                            gt,
                            child_of,
                            &obstacles.ancestors,
                        );
                        for z in 0..sim.nz {
                            let lz = -half_l + (z as f32 + 0.5) * sim.cell_dz;
                            let row = z * sim.nx;
                            for x in 0..sim.nx {
                                let lx = -half_w + (x as f32 + 0.5) * sim.cell_dx;
                                let w_cell = sim_affine.transform_point3(Vec3::new(lx, 0.0, lz));
                                if let Some(wy) =
                                    super::terrain::sample_grid_mesh_world_height_affine(
                                        gt_mesh,
                                        t_affine,
                                        gt_rt.width,
                                        gt_rt.depth,
                                        gt_rt.current_subdivisions,
                                        w_cell.x,
                                        w_cell.z,
                                    )
                                {
                                    let local_bed = sim_inv
                                        .transform_point3(Vec3::new(w_cell.x, wy, w_cell.z))
                                        .y;
                                    if local_bed.is_finite() {
                                        let rel = local_bed.clamp(0.0, sim.max_transparent_depth);
                                        sim.bed_height[row + x] = sim.bed_height[row + x].max(rel);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if sim.height_image_handle.is_none()
            && let Some(img_assets) = images.as_deref_mut()
        {
            let image = Image::new(
                Extent3d {
                    width: sim.nx as u32,
                    height: sim.nz as u32,
                    depth_or_array_layers: 1,
                },
                TextureDimension::D2,
                sim.rgba_scratch.clone(),
                TextureFormat::Rgba8Unorm,
                RenderAssetUsages::MAIN_WORLD | RenderAssetUsages::RENDER_WORLD,
            );
            sim.height_image_handle = Some(img_assets.add(image));
        }

        if !sim.material_upgraded
            && super::water::pbr_shader_libs_ready(shaders.as_deref())
            && let Some(sim_tex) = sim.height_image_handle.clone()
            && let Some(water_mats) = water_materials.as_deref_mut()
        {
            let mut spec = sim.water_spec.clone();
            spec.config.foam_enabled = sim.foam_enabled;
            spec.config.foam_width = if sim.foam_enabled {
                spec.config.foam_width.max(0.85)
            } else {
                0.0
            };
            spec.config.anim_speed = sim.update_speed;
            spec.config.refraction_color = sim.refraction_color.clone();
            spec.config.scatter_color = sim.scatter_color.clone();
            spec.config.max_transparent_depth = sim.max_transparent_depth;
            spec.only_at_night = sim.only_at_night;
            let mut ext = build_water_extended_material(
                &spec,
                sim.base_standard.clone(),
                None,
                Some(sim_tex),
            );
            ext.extension.uniforms.sun_dir_and_heatmap.w = sim.heatmap_max_speed;
            ext.extension.uniforms.heatmap_start_color = Vec4::new(
                sim.heatmap_start_rgb[0],
                sim.heatmap_start_rgb[1],
                sim.heatmap_start_rgb[2],
                0.0,
            );
            ext.extension.uniforms.heatmap_end_color = Vec4::new(
                sim.heatmap_end_rgb[0],
                sim.heatmap_end_rgb[1],
                sim.heatmap_end_rgb[2],
                0.0,
            );
            let mat_handle = water_mats.add(ext);
            sim.water_mat_handle = Some(mat_handle.clone());
            sim.material_upgraded = true;
            commands
                .entity(entity)
                .remove::<MeshMaterial3d<StandardMaterial>>()
                .insert((
                    MeshMaterial3d(mat_handle),
                    WaterAnimatedMaterial {
                        slot: sim.slot,
                        anim_speed: sim.update_speed,
                        only_at_night: sim.only_at_night,
                        node_visible: sim.water_spec.node_visible,
                    },
                ));
        }

        if sim.running {
            sim.step(dt);
        }
        sim.event_emit_accum_sec += dt;

        let should_emit_update = sim.update_count != sim.last_reported_update_count
            && (sim.last_reported_update_count == u64::MAX
                || sim.update_count == 0
                || sim.event_emit_accum_sec >= 0.15);
        if should_emit_update {
            if let Some(events) = pending_events.as_deref_mut() {
                events.push(
                    sim.slot,
                    CanvasEvent::WidgetInteraction {
                        layer_id: sim.node_id.clone(),
                        kind: "shallowWaterUpdate".to_owned(),
                        value: sim.update_count.to_string(),
                    },
                );
            }
            sim.last_reported_update_count = sim.update_count;
            sim.event_emit_accum_sec = 0.0;
        }

        if let Some(reg) = visual_registry.as_deref_mut() {
            reg.set_shallow_water_snapshot(
                sim.slot,
                &sim.node_id,
                ShallowWaterSnapshot {
                    reset_tick: sim.reset_tick,
                    nx: sim.nx,
                    nz: sim.nz,
                    sim_width: sim.sim_width,
                    sim_length: sim.sim_length,
                    height: sim.height.clone(),
                    bed_height: sim.bed_height.clone(),
                    vel_x: sim.vel_x.clone(),
                    vel_z: sim.vel_z.clone(),
                    foam: sim.foam.clone(),
                    update_count: sim.update_count,
                    last_reported_update_count: sim.last_reported_update_count,
                },
            );
        }

        if sim.dirty_gpu {
            if let Some(handle) = sim.height_image_handle.as_ref()
                && let Some(img_assets) = images.as_deref_mut()
                && let Some(mut img) = img_assets.get_mut(handle)
            {
                img.data = Some(sim.rgba_scratch.clone());
            }
            if let Some(mesh_assets) = meshes.as_deref_mut()
                && let Some(mut mesh) = mesh_assets.get_mut(&sim.mesh_handle)
            {
                sim.apply_to_mesh(&mut mesh);
            }
            sim.dirty_gpu = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shallow_water_outflow_adds_volume_and_respects_pause_and_reset() {
        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-1".to_owned(),
            20.0,
            20.0,
            1.0,
            1.0,
            true,
            true,
            "#1b6b84".to_owned(),
            "#0e4d64".to_owned(),
            8.0,
            vec![TwinOutflowPoint {
                position: [0.0, 0.0, 0.0],
                radius: 2.0,
                flow_rate: 4.0,
            }],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        assert!((sim.total_water_volume()).abs() < 1e-6);

        for _ in 0..10 {
            sim.step(0.05);
        }
        let vol_running = sim.total_water_volume();
        assert!(vol_running > 0.5, "outflow should accumulate water volume");

        sim.pause();
        sim.step(0.2);
        assert!(
            (sim.total_water_volume() - vol_running).abs() < 1e-5,
            "paused simulation must not advance"
        );

        sim.reset();
        assert!((sim.total_water_volume()).abs() < 1e-6);
    }

    #[test]
    fn shallow_water_captures_obstacle_bounds_and_skips_water_and_flagged_nodes() {
        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-1".to_owned(),
            20.0,
            20.0,
            1.0,
            1.0,
            true,
            true,
            "#1b6b84".to_owned(),
            "#0e4d64".to_owned(),
            8.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        let bounds = vec![
            (
                "sw-1".to_owned(),
                NodeWorldBounds {
                    center: [0.0, 5.0, 0.0],
                    size: [20.0, 10.0, 20.0],
                },
                false,
            ),
            (
                "skip-me".to_owned(),
                NodeWorldBounds {
                    center: [-5.0, 2.0, -5.0],
                    size: [4.0, 4.0, 4.0],
                },
                true,
            ),
            (
                "building".to_owned(),
                NodeWorldBounds {
                    center: [3.0, 1.5, 3.0],
                    size: [4.0, 3.0, 4.0],
                },
                false,
            ),
        ];

        sim.capture_gis_depth_from_bounds(&bounds);
        let max_bed = sim.bed_height.iter().copied().fold(0.0_f32, f32::max);
        assert!(
            (max_bed - 3.0).abs() < 0.01,
            "building obstacle top at y=3.0 should raise bed_height"
        );
        // Skipped region at (-5, -5) must remain 0.0.
        let skip_idx = 5 * sim.nx + 5;
        assert!((sim.bed_height[skip_idx]).abs() < 1e-6);
    }

    #[test]
    fn shallow_water_step_ignores_nan_dt_and_non_finite_emitters() {
        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-nan".to_owned(),
            20.0,
            20.0,
            1.0,
            1.0,
            true,
            true,
            "#1b6b84".to_owned(),
            "#0e4d64".to_owned(),
            8.0,
            vec![
                TwinOutflowPoint {
                    position: [0.0, 0.0, 0.0],
                    radius: f32::NAN,
                    flow_rate: 4.0,
                },
                TwinOutflowPoint {
                    position: [f32::NAN, 0.0, 0.0],
                    radius: 2.0,
                    flow_rate: 4.0,
                },
                TwinOutflowPoint {
                    position: [2.0, 0.0, 2.0],
                    radius: 2.0,
                    flow_rate: 2.0,
                },
            ],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );

        sim.step(f32::NAN);
        sim.step(f32::INFINITY);
        assert!(sim.height.iter().all(|v| v.is_finite()));
        assert!(sim.vel_x.iter().all(|v| v.is_finite()));
        assert!(sim.vel_z.iter().all(|v| v.is_finite()));
        assert!(sim.foam.iter().all(|v| v.is_finite()));

        sim.update_speed = f32::NAN;
        sim.step(0.016);
        assert!(sim.height.iter().all(|v| v.is_finite()));

        sim.update_speed = 1.0;
        sim.step(0.05);
        assert!(sim.total_water_volume() > 0.0);
        assert!(sim.height.iter().all(|v| v.is_finite()));
        assert!(sim.vel_x.iter().all(|v| v.is_finite()));
        assert!(sim.vel_z.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn shallow_water_forwards_only_at_night_recaptures_async_bounds_and_isolates_skip_apps() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<NodeVisualRegistry>()
            .init_resource::<ShallowWaterSkipRegistry>()
            .init_resource::<Assets<Image>>()
            .init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<Assets<WaterExtendedMaterial>>()
            .add_systems(Update, step_shallow_water_simulations);

        let mut mats_other = Assets::<StandardMaterial>::default();
        let foreign_uuid = bevy::asset::uuid::Uuid::from_u64_pair(0x534b_4950_0000_0001, 9002);
        let foreign_id = AssetId::Uuid { uuid: foreign_uuid };
        let _ = mats_other.insert(foreign_id, StandardMaterial::default());
        record_shallow_water_skip_handle(foreign_id, "foreign-skip-node");

        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-night".to_owned(),
            20.0,
            20.0,
            1.0,
            1.0,
            false,
            true,
            "#1b6b84".to_owned(),
            "#0e4d64".to_owned(),
            8.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        sim.only_at_night = true;
        let e = app.world_mut().spawn(sim).id();

        app.update();

        // Foreign skip handle from another App must not be consumed by this App.
        assert!(
            !app.world()
                .resource::<ShallowWaterSkipRegistry>()
                .is_excluded("foreign-skip-node")
        );

        let anim = app
            .world()
            .get::<WaterAnimatedMaterial>(e)
            .expect("upgraded to WaterAnimatedMaterial");
        assert!(anim.only_at_night);

        // Now an async GltfModel adds NodeWorldBounds on a later frame -> bed_height must recapture.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_world_bounds(
                0,
                "async-building",
                NodeWorldBounds {
                    center: [2.0, 2.0, 2.0],
                    size: [4.0, 4.0, 4.0],
                },
            );
        app.update();

        let sim_after = app.world().get::<ShallowWaterSimState>(e).expect("sim");
        assert_eq!(sim_after.last_bounds_count, 1);
        let max_bed = sim_after.bed_height.iter().copied().fold(0.0_f32, f32::max);
        assert!((max_bed - 4.0).abs() < 0.01);

        // Drain foreign queue cleanly so global static does not retain test entry.
        let mut cleanup = ShallowWaterSkipRegistry::default();
        cleanup.drain_pending();
    }

    #[test]
    fn tier5_adversarial_shallow_water_zero_dimensions_and_non_finite_dt() {
        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-zero".to_owned(),
            0.0,
            0.0,
            0.0,
            f32::INFINITY,
            true,
            true,
            "#1b6b84".to_owned(),
            "#0e4d64".to_owned(),
            0.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        assert!(sim.nx >= 16 && sim.nz >= 16);
        assert!(sim.cell_dx > 0.0 && sim.cell_dz > 0.0);
        sim.step(f32::NAN);
        sim.step(f32::INFINITY);
        sim.step(-1.0);
        assert!(sim.height.iter().all(|v| v.is_finite()));
        assert!(sim.vel_x.iter().all(|v| v.is_finite()));
        assert!(sim.vel_z.iter().all(|v| v.is_finite()));
        assert_eq!(
            sim.update_count, 0,
            "non-finite/negative dt must not increment update_count"
        );

        sim.update_speed = 1.0;
        sim.step(0.05);
        sim.step(0.05);
        assert_eq!(
            sim.update_count, 2,
            "two valid steps must report update_count == 2"
        );
        sim.reset();
        assert_eq!(
            sim.update_count, 0,
            "reset must clear update_count back to 0"
        );
    }

    #[test]
    fn shallow_water_resolves_bound_material_preserves_state_on_pause_and_emits_update_events() {
        use bevy::camera::visibility::RenderLayers;
        use bevy::platform::collections::HashMap;
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinNodeKind, TwinPropValue, TwinSceneDocument,
            TwinSceneNode,
        };
        use std::collections::BTreeMap;

        let mut app = App::new();
        app.insert_resource(Assets::<Mesh>::default())
            .insert_resource(Assets::<StandardMaterial>::default())
            .insert_resource(Assets::<Image>::default())
            .insert_resource(NodeVisualRegistry::default())
            .insert_resource(Pending3dEvents::default())
            .insert_resource(ShallowWaterSkipRegistry::default())
            .add_systems(Update, step_shallow_water_simulations);

        let mat_def = TwinMaterialDef {
            id: "mat-sw".to_owned(),
            name: "浅水模拟材质".to_owned(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig {
                foam_enabled: false,
                refraction_color: "#ff5500".to_owned(),
                scatter_color: "#00aa88".to_owned(),
                max_transparent_depth: 22.0,
                ..TwinWaterMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };

        let make_node = |running: bool, reset_tick: i64| TwinSceneNode {
            id: "sw-mat-node".to_owned(),
            name: "浅水模拟".to_owned(),
            kind: TwinNodeKind::ShallowWater,
            visible: true,
            material_id: Some("mat-sw".to_owned()),
            payload: Some(TwinNodePayload::ShallowWater {
                sim_width: 24.0,
                sim_length: 24.0,
                precision: 2.0,
                update_speed: 2.0,
                running,
                refraction_color: "#1e88e5".to_owned(),
                scatter_color: "#4fc3f7".to_owned(),
                max_transparent_depth: 12.0,
                foam_enabled: true,
                outflow_points: vec![TwinOutflowPoint {
                    position: [0.0, 1.0, 0.0],
                    radius: 3.0,
                    flow_rate: 6.0,
                }],
            }),
            extra_props: BTreeMap::from([("resetTick".to_owned(), TwinPropValue::Int(reset_tick))]),
            ..TwinSceneNode::default()
        };

        let spawn_once = |world: &mut World, node: &TwinSceneNode, mat: &TwinMaterialDef| {
            let twin_doc = TwinSceneDocument {
                nodes: vec![node.clone()],
                materials: vec![mat.clone()],
                ..TwinSceneDocument::default()
            };
            let existing: Vec<Entity> = world
                .query_filtered::<Entity, With<ShallowWaterSimState>>()
                .iter(world)
                .collect();
            for e in existing {
                world.despawn(e);
            }
            let mut mat_map = HashMap::new();
            mat_map.insert(mat.id.as_str(), mat);
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                        let mut commands = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node,
                            twin_doc: &twin_doc,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            material_map: &mat_map,
                            is_night: false,
                            weather_mods: crate::env::SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            binary_hub: None,
                            plot_scale: 1.0,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            visual_registry: &mut registry,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_shallow_water_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            world.flush();
        };

        // 1. Initial spawn resolves bound 浅水模拟材质 (#ff5500 / #00aa88 / depth 22 / foam false)
        let running_node = make_node(true, 0);
        spawn_once(app.world_mut(), &running_node, &mat_def);
        app.update();

        let (vol_running, count_running) = {
            let mut q = app.world_mut().query::<&ShallowWaterSimState>();
            let sim = q.single(app.world()).expect("spawned shallow water sim");
            assert_eq!(sim.refraction_color, "#ff5500");
            assert_eq!(sim.scatter_color, "#00aa88");
            assert!((sim.max_transparent_depth - 22.0).abs() < 1e-4);
            assert!(!sim.foam_enabled);
            assert!(sim.update_count >= 16);
            assert!(sim.total_water_volume() > 0.1);
            (sim.total_water_volume(), sim.update_count)
        };
        let events1 = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(
            events1.iter().any(|e| matches!(
                e,
                CanvasEvent::WidgetInteraction { layer_id, kind, value }
                    if layer_id == "sw-mat-node"
                        && kind == "shallowWaterUpdate"
                        && value == &count_running.to_string()
            )),
            "stepping must emit shallowWaterUpdate WidgetInteraction with live update_count, got {events1:?}"
        );

        // 2. Respawning paused (`running = false`, same `resetTick = 0`) preserves accumulated water & update_count
        let paused_node = make_node(false, 0);
        spawn_once(app.world_mut(), &paused_node, &mat_def);
        app.update();
        {
            let mut q = app.world_mut().query::<&ShallowWaterSimState>();
            let sim = q.single(app.world()).expect("paused shallow water sim");
            assert_eq!(
                sim.update_count, count_running,
                "pause must preserve update_count"
            );
            assert!(
                (sim.total_water_volume() - vol_running).abs() < 1e-3,
                "pause must preserve accumulated water volume"
            );
        }

        // 3. Incrementing `resetTick` clears accumulated water & emits update_count == 0
        let reset_node = make_node(false, 1);
        spawn_once(app.world_mut(), &reset_node, &mat_def);
        app.update();
        {
            let mut q = app.world_mut().query::<&ShallowWaterSimState>();
            let sim = q.single(app.world()).expect("reset shallow water sim");
            assert_eq!(
                sim.update_count, 0,
                "resetTick increment must reset update_count to 0"
            );
            assert!(
                sim.total_water_volume().abs() < 1e-5,
                "resetTick increment must clear water"
            );
        }
        let events_reset = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(
            events_reset.iter().any(|e| matches!(
                e,
                CanvasEvent::WidgetInteraction { layer_id, kind, value }
                    if layer_id == "sw-mat-node" && kind == "shallowWaterUpdate" && value == "0"
            )),
            "reset must emit shallowWaterUpdate with value 0"
        );
    }

    #[test]
    fn shallow_water_ignore_y_and_rise_height_raises_water_even_at_zero_flow_rate() {
        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-rise".to_owned(),
            20.0,
            20.0,
            1.0,
            2.0,
            true,
            true,
            "#008099".to_owned(),
            "#338c8c".to_owned(),
            15.0,
            vec![TwinOutflowPoint {
                position: [0.0, 0.0, 0.0],
                radius: 4.0,
                flow_rate: 0.0,
            }],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        sim.emitter_overrides = vec![(false, 0.4)];
        sim.step(0.05);
        assert!(
            sim.total_water_volume().abs() < 1e-5,
            "ignore_y=false with zero flow_rate must remain dry"
        );

        sim.emitter_overrides = vec![(true, 0.4)];
        for _ in 0..4 {
            sim.step(0.05);
        }
        assert!(
            sim.total_water_volume() > 1.0,
            "ignore_y=true with rise_height=0.4 must raise water column, got vol={}",
            sim.total_water_volume()
        );
    }

    #[test]
    fn def_twin_15_mesh_bed_rasterization_sloped_ramp_and_bridge_underflow() {
        let mut sim = ShallowWaterSimState::new(
            0,
            "sw-mesh-bed".to_owned(),
            20.0,
            20.0,
            1.0,
            2.0,
            false,
            true,
            "#008099".to_owned(),
            "#338c8c".to_owned(),
            10.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );

        // 1. Sloped ramp mesh from x=-8 (y=0) to x=+8 (y=4) across z in [-4, 4]
        let mut ramp = Mesh::new(
            bevy::mesh::PrimitiveTopology::TriangleList,
            RenderAssetUsages::MAIN_WORLD,
        );
        ramp.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![
                [-8.0_f32, 0.0, -4.0],
                [8.0, 4.0, -4.0],
                [8.0, 4.0, 4.0],
                [-8.0, 0.0, 4.0],
            ],
        );
        ramp.insert_indices(bevy::mesh::Indices::U32(vec![0, 2, 1, 0, 3, 2]));
        sim.rasterize_mesh_into_bed_height(
            &ramp,
            bevy::math::Affine3A::IDENTITY,
            bevy::math::Affine3A::IDENTITY,
        );

        let mid_j = sim.nz / 2;
        let low_x_idx = mid_j * sim.nx + (sim.nx / 4);
        let high_x_idx = mid_j * sim.nx + (sim.nx * 3 / 4);
        assert!(
            sim.bed_height[high_x_idx] > sim.bed_height[low_x_idx] + 1.0,
            "sloped mesh ramp must rasterize ascending bed height: low={}, high={}",
            sim.bed_height[low_x_idx],
            sim.bed_height[high_x_idx]
        );

        // 2. Elevated bridge deck floating at y=5.0 (well above water surface) must NOT block bed underneath
        let mut bridge_sim = ShallowWaterSimState::new(
            0,
            "sw-bridge".to_owned(),
            20.0,
            20.0,
            1.0,
            2.0,
            false,
            true,
            "#008099".to_owned(),
            "#338c8c".to_owned(),
            10.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        let mut bridge = Mesh::new(
            bevy::mesh::PrimitiveTopology::TriangleList,
            RenderAssetUsages::MAIN_WORLD,
        );
        bridge.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![
                [-4.0_f32, 5.0, -4.0],
                [4.0, 5.0, -4.0],
                [4.0, 5.0, 4.0],
                [-4.0, 5.0, 4.0],
            ],
        );
        bridge.insert_indices(bevy::mesh::Indices::U32(vec![0, 2, 1, 0, 3, 2]));
        bridge_sim.rasterize_mesh_into_bed_height(
            &bridge,
            bevy::math::Affine3A::IDENTITY,
            bevy::math::Affine3A::IDENTITY,
        );
        let center_idx = (bridge_sim.nz / 2) * bridge_sim.nx + (bridge_sim.nx / 2);
        assert!(
            bridge_sim.bed_height[center_idx] < 0.1,
            "elevated bridge deck at y=5.0 must allow under-flow clearance, got bed={}",
            bridge_sim.bed_height[center_idx]
        );

        // 3. Diagonal vertical wall from (-6,-6) to (+6,+6) must stamp along the diagonal
        //    without filling the entire 12×12 XZ AABB corners (-5,+5) / (+5,-5).
        let mut wall_sim = ShallowWaterSimState::new(
            0,
            "sw-diag-wall".to_owned(),
            20.0,
            20.0,
            1.0,
            2.0,
            false,
            true,
            "#008099".to_owned(),
            "#338c8c".to_owned(),
            10.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        let mut diag_wall = Mesh::new(
            bevy::mesh::PrimitiveTopology::TriangleList,
            RenderAssetUsages::MAIN_WORLD,
        );
        diag_wall.insert_attribute(
            Mesh::ATTRIBUTE_POSITION,
            vec![
                [-6.0_f32, 0.0, -6.0],
                [6.0, 0.0, 6.0],
                [6.0, 2.0, 6.0],
                [-6.0, 2.0, -6.0],
            ],
        );
        diag_wall.insert_indices(bevy::mesh::Indices::U32(vec![0, 1, 2, 0, 2, 3]));
        wall_sim.rasterize_mesh_into_bed_height(
            &diag_wall,
            bevy::math::Affine3A::IDENTITY,
            bevy::math::Affine3A::IDENTITY,
        );
        let diag_center = (wall_sim.nz / 2) * wall_sim.nx + (wall_sim.nx / 2);
        let off_diag_corner = (wall_sim.nz * 3 / 4) * wall_sim.nx + (wall_sim.nx / 4);
        assert!(
            wall_sim.bed_height[diag_center] > 1.5,
            "diagonal wall center must be rasterized, got {}",
            wall_sim.bed_height[diag_center]
        );
        assert!(
            wall_sim.bed_height[off_diag_corner] < 0.1,
            "off-diagonal AABB corner must stay open water (not AABB-stamped), got {}",
            wall_sim.bed_height[off_diag_corner]
        );
    }
}
