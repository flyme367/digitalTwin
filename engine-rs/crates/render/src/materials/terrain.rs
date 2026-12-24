//! Procedural Terrain heightfield + polygon flattening (`F11.3`), Material Brush splat blending (`F11.5`),
//! and cross-platform non-blocking terrain mesh synthesis (`wasm32` frame-sliced + native multi-threaded).

#[cfg(not(target_arch = "wasm32"))]
use std::{
    collections::VecDeque,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

use bevy::{
    asset::RenderAssetUsages,
    camera::{primitives::Aabb, visibility::RenderLayers},
    ecs::system::SystemParam,
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, PrimitiveTopology, VertexAttributeValues},
    prelude::*,
    render::render_resource::TextureFormat,
};
use digitaltwin_scene::{
    TwinBrushStroke, TwinGisTerrainProvider, TwinNodePayload, TwinPropValue, TwinSceneNode,
    TwinTerrainFlattenZone,
};
#[cfg(not(target_arch = "wasm32"))]
use parking_lot::{Condvar, Mutex};

use crate::{
    asset_hub::BinaryAssetHub,
    materials::{MaterialResolveInput, resolve_node_material},
    registry::{NodeVisualRegistry, NodeWorldBounds, TerrainHeightfieldCollider},
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
    shading::SlotViewportShading,
};

/// Default coarse preview grid subdivisions built synchronously on Frame 0 (`17 * 17 = 289` vertices, `< 0.05 ms`)
/// while high-resolution terrain meshes synthesize asynchronously in the background.
pub const DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS: u32 = 16;

/// Maximum per-axis subdivisions built synchronously within the same `PostUpdate` pass during
/// zero-despawn interactive in-place terrain edits (`129 * 129 = 16,641` vertices, ~1–3 ms in WASM)
/// so sculpting/flattening/holes never lag behind or flash a coarse preview mesh.
pub const MAX_SYNC_INTERACTIVE_TERRAIN_SUBDIVISIONS: u32 = 128;

/// Default vertex-phase operations processed per frame per active terrain build in frame-sliced mode (`wasm32`).
pub const DEFAULT_FRAME_SLICE_VERTEX_BUDGET: usize = 4_096;

/// Exterior smoothstep skirt blending radius (in meters) around [`TwinTerrainFlattenZone`] polygons.
pub const FLATTEN_SKIRT_BLEND_RADIUS: f32 = 2.5;

/// Execution backend for non-blocking terrain mesh synthesis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TerrainAsyncMode {
    /// Platform-optimal non-blocking backend: background multi-threaded compute pool on native
    /// desktop/Linux (`not(target_arch = "wasm32")`) and COOP/COEP-free frame-sliced stepping on Web (`wasm32`).
    #[default]
    Auto,
    /// Incremental row-sliced synthesis budgeted across frames without spawning threads
    /// (always available on both `wasm32` and native).
    FrameSliced,
    /// Multi-threaded background worker pool on native (`not(target_arch = "wasm32")`);
    /// automatically falls back to [`Self::FrameSliced`] on `wasm32` so `SharedArrayBuffer`/COOP+COEP is never required.
    BackgroundThreads,
}

impl TerrainAsyncMode {
    /// Returns `true` when this mode executes via incremental per-frame slicing on the current target.
    #[must_use]
    pub const fn uses_frame_slicing(self) -> bool {
        #[cfg(target_arch = "wasm32")]
        {
            let _ = self;
            true
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            matches!(self, Self::FrameSliced)
        }
    }
}

/// Cross-platform scheduling configuration resource for asynchronous terrain mesh building.
#[derive(Resource, Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerrainAsyncConfig {
    /// Maximum total vertex operations processed per frame across active tasks in [`TerrainAsyncMode::FrameSliced`].
    pub frame_slice_vertex_budget: usize,
    /// Selected execution strategy (`Auto` by default).
    pub mode: TerrainAsyncMode,
}

impl Default for TerrainAsyncConfig {
    fn default() -> Self {
        Self {
            frame_slice_vertex_budget: DEFAULT_FRAME_SLICE_VERTEX_BUDGET,
            mode: TerrainAsyncMode::Auto,
        }
    }
}

/// Shared per-frame vertex budget coordinator ensuring simultaneous [`TerrainAsyncMode::FrameSliced`]
/// builds across `GisPlugin` (`Update`) and `MaterialsPlugin` (`PostUpdate`) never exceed
/// [`TerrainAsyncConfig::frame_slice_vertex_budget`] in a single frame on `wasm32`.
#[derive(Resource, Debug, Default)]
pub struct TerrainFrameSliceBudgetState {
    last_frame: Option<u32>,
    remaining_vertices: usize,
    terrain_cursor: usize,
    gis_cursor: usize,
}

impl TerrainFrameSliceBudgetState {
    pub(crate) fn begin_pass(&mut self, frame_opt: Option<u32>, total_budget: usize) -> usize {
        let clamped = total_budget.max(1);
        match frame_opt {
            Some(frame) => {
                if self.last_frame != Some(frame) {
                    self.last_frame = Some(frame);
                    self.remaining_vertices = clamped;
                }
                self.remaining_vertices
            }
            None => {
                self.remaining_vertices = clamped;
                clamped
            }
        }
    }

    pub(crate) fn consume(&mut self, vertices: usize) {
        self.remaining_vertices = self.remaining_vertices.saturating_sub(vertices);
    }

    #[must_use]
    pub(crate) const fn terrain_cursor(&self) -> usize {
        self.terrain_cursor
    }

    pub(crate) fn advance_terrain_cursor(&mut self, delta: usize) {
        self.terrain_cursor = self.terrain_cursor.wrapping_add(delta);
    }

    #[must_use]
    pub(crate) const fn gis_cursor(&self) -> usize {
        self.gis_cursor
    }

    pub(crate) fn advance_gis_cursor(&mut self, delta: usize) {
        self.gis_cursor = self.gis_cursor.wrapping_add(delta);
    }
}

/// Compact 6-parameter terrain sculpt brush stamp (`[x, z, radius, delta_y, softness, shape_id]`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TerrainSculptStamp {
    /// Local or world X coordinate in meters.
    pub x: f32,
    /// Local or world Z coordinate in meters.
    pub z: f32,
    /// Brush radius in meters.
    pub radius: f32,
    /// Peak vertical displacement delta in meters.
    pub delta_y: f32,
    /// Edge softness (`0.0..=1.0`).
    pub softness: f32,
    /// `true` for square Chebyshev footprint, `false` for circular Euclidean footprint.
    pub square: bool,
}

/// Sculpt brush operation kind decoded from `sculptStamps` 6-tuple code (`chunk[5]`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TerrainSculptKind {
    /// Additive vertical elevation delta (`value > 0` raises, `value < 0` lowers).
    #[default]
    Displace,
    /// Local Gaussian neighborhood smoothing (`value` = blend strength `0.05..=1.0`).
    Smooth,
    /// Levels affected terrain vertices toward target local elevation `value` (meters).
    Flatten,
    /// True mesh triangle cutout (`value >= 0` carves transparent hole, `value < 0` restores).
    Hole,
}

/// Ordered terrain sculpt command supporting displace, smooth, flatten, and hole carving.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TerrainSculptCommand {
    /// Local X coordinate in meters.
    pub x: f32,
    /// Local Z coordinate in meters.
    pub z: f32,
    /// Brush radius in meters.
    pub radius: f32,
    /// Operation-specific scalar parameter (displacement delta, smooth strength, flatten local Y, or hole sign).
    pub value: f32,
    /// Edge softness (`0.0..=1.0`).
    pub softness: f32,
    /// `true` for square Chebyshev footprint, `false` for circular Euclidean footprint.
    pub square: bool,
    /// Sculpt operation kind.
    pub kind: TerrainSculptKind,
}

/// Compact 7-parameter terrain material-layer paint stamp
/// (`[x, z, radius, strength, softness, shape_id, layer_index]`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TerrainLayerPaintStamp {
    /// Local or world X coordinate in meters.
    pub x: f32,
    /// Local or world Z coordinate in meters.
    pub z: f32,
    /// Brush radius in meters.
    pub radius: f32,
    /// Blend strength (`0.0..=1.0`, negative erases back toward base layer).
    pub strength: f32,
    /// Edge softness (`0.0..=1.0`).
    pub softness: f32,
    /// `true` for square Chebyshev footprint, `false` for circular Euclidean footprint.
    pub square: bool,
    /// Target `terrain-material-layer` index (`0 = 草地`, `1 = 土地`, `2+ = custom layers`).
    pub layer_index: u32,
}

/// Runtime state attached to procedural `Terrain` entities with deferred heightmap/JSON loading
/// and non-blocking high-resolution mesh synthesis.
#[derive(Component, Debug, Clone)]
pub struct TerrainSurfaceRuntime {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning scene node ID.
    pub node_id: String,
    /// Terrain X span in meters.
    pub width: f32,
    /// Terrain Z span in meters.
    pub height: f32,
    /// Target grid subdivisions per axis.
    pub subdivisions: u32,
    /// Active grid subdivisions currently baked into `mesh_handle` (starts at coarse preview when `subdivisions > 16`).
    pub current_subdivisions: u32,
    /// Vertical elevation multiplier applied to normalized heightmap samples.
    pub height_scale: f32,
    /// When `true`, explicit user `heightmapMaxHeight` overrides JSON-inferred elevation scale.
    pub height_scale_override: bool,
    /// When `true`, starts as a flat level datum (`y = 0`) matching ShanHaiBi v4.7.14 `地表 > 地形`
    /// until sculpted or displaced by a heightmap/JSON file.
    pub flat_datum: bool,
    /// Procedural alpine mountain relief seed (`0` = canonical default alpine range).
    pub terrain_seed: u32,
    /// Optional raw heightmap asset URL/key for deferred [`BinaryAssetHub`] resolution.
    pub heightmap_url: Option<String>,
    /// Optional JSON heightfield path (`terrain-json-path`) resolved from [`BinaryAssetHub::get_json_blob`].
    pub terrain_json_path: Option<String>,
    /// Optional heightmap image handle (`linear = true`).
    pub heightmap_handle: Option<Handle<Image>>,
    /// Polygon flattening zones (`TwinTerrainFlattenZone`).
    pub flatten_zones: Vec<TwinTerrainFlattenZone>,
    /// Interactive terrain sculpt elevation stamps (`地形雕塑`).
    pub sculpt_stamps: Vec<TerrainSculptStamp>,
    /// Ordered terrain sculpt commands decoded from `sculptStamps` (displace, smooth, flatten, hole).
    pub sculpt_commands: Vec<TerrainSculptCommand>,
    /// Interactive terrain material-layer paint stamps (`草地`/`土地`/custom layers).
    pub layer_paint_stamps: Vec<TerrainLayerPaintStamp>,
    /// Linear RGB palette for all `terrain-material-layer` children under `地形材质`.
    pub layer_palette: Vec<[f32; 3]>,
    /// Per-layer visibility flags aligned with `layer_palette` so hiding a layer never shifts indices.
    pub layer_visibility: Vec<bool>,
    /// Custom primary/secondary biome RGB overrides from child `terrain-material-layer` nodes.
    pub custom_layer_tints: Option<([f32; 3], Option<[f32; 3]>)>,
    /// Deterministic thermal-erosion talus relaxation passes applied to sculpted/heightmap relief.
    pub thermal_erosion_iters: u32,
    /// Target mesh handle updated as preview, full-res procedural, and heightmap stages complete.
    pub mesh_handle: Handle<Mesh>,
    /// Monotonic counter incremented each time `mesh_handle` receives an upgraded heightfield mesh.
    pub mesh_revision: u64,
    /// Monotonic rebuild request generation incremented by [`Self::mark_dirty_for_rebuild`] so stale
    /// in-flight background or frame-sliced tasks are superseded immediately.
    pub rebuild_generation: u64,
    /// When `true` and `subdivisions <= MAX_SYNC_INTERACTIVE_TERRAIN_SUBDIVISIONS`,
    /// `resolve_pending_terrain_heightmaps` completes the in-place mesh swap synchronously in the
    /// same `PostUpdate` pass so interactive sculpting has zero multi-frame lag or preview flash.
    pub prefer_sync_rebuild: bool,
    /// Content hash of material inputs used to avoid churning `MeshMaterial3d` during pure sculpt edits.
    pub material_signature: u64,
    /// True once the final target mesh (including heightmap displacement when configured) has been applied.
    pub applied: bool,
}

impl TerrainSurfaceRuntime {
    /// Marks this terrain surface dirty so `resolve_pending_terrain_heightmaps` cancels/supersedes
    /// any in-flight task and schedules a fresh non-blocking mesh rebuild on the next tick.
    pub fn mark_dirty_for_rebuild(&mut self) {
        self.rebuild_generation = self.rebuild_generation.wrapping_add(1);
        self.current_subdivisions = 0;
        self.applied = false;
    }

    /// Updates `heightmap_url`, clears any cached `heightmap_handle`, and marks this surface dirty
    /// for an immediate non-blocking rebuild.
    pub fn set_heightmap_url(&mut self, url: Option<String>) {
        self.heightmap_url = url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(str::to_owned);
        self.heightmap_handle = None;
        self.mark_dirty_for_rebuild();
    }

    #[must_use]
    pub(crate) fn needs_cpu_build(
        &self,
        binary_hub: Option<&BinaryAssetHub>,
        images: Option<&Assets<Image>>,
    ) -> bool {
        if self.applied {
            return false;
        }
        let handle_ready = self
            .heightmap_url
            .as_deref()
            .and_then(|u| binary_hub?.resolve_image(u, true))
            .or_else(|| self.heightmap_handle.clone())
            .and_then(|h| images?.get(&h))
            .is_some_and(TerrainHeightmapSnapshot::is_image_ready);
        let json_ready = self
            .terrain_json_path
            .as_deref()
            .and_then(|p| binary_hub?.get_json_blob(p))
            .is_some_and(|bytes| !bytes.is_empty());
        handle_ready || json_ready || self.current_subdivisions < self.subdivisions.clamp(1, 256)
    }
}

/// Runtime state attached to `MaterialBrush` splat-blending overlay entities.
#[derive(Component, Debug, Clone)]
pub struct MaterialBrushRuntime {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning scene node ID.
    pub node_id: String,
    /// Brush radius in meters.
    pub brush_radius: f32,
    /// Target material ID from `doc.materials`.
    pub target_material_id: Option<String>,
    /// Brush stroke polylines.
    pub strokes: Vec<TwinBrushStroke>,
    /// Mesh handle conformed onto underlying terrain heightfields.
    pub mesh_handle: Handle<Mesh>,
    /// Additional sub-mesh handles `(mesh, y_offset)` when mixed water + non-water channels coexist.
    pub extra_mesh_handles: Vec<(Handle<Mesh>, f32)>,
    /// Spawned child sub-mesh entities matching `extra_mesh_handles` for zero-despawn updates.
    pub extra_part_entities: Vec<Entity>,
    /// Monotonic capture tick (`截取地形`) or terrain revision conformed so far.
    pub conformed_signature: u64,
}

/// Resolved geometry and material payload for a single `MaterialBrush` stroke partition.
#[derive(Debug, Clone)]
pub struct PendingMaterialBrushPart {
    /// Rebuilt stroke splat mesh (with `y_offset` applied).
    pub mesh: Mesh,
    /// Vertical layer separation offset in meters.
    pub y_offset: f32,
    /// True if this partition resolves to a `TwinMaterialKind::Water` material.
    pub is_water_material: bool,
    /// Resolved fallback / PBR `StandardMaterial`.
    pub standard_material: StandardMaterial,
    /// Water upgrade spec when `is_water_material == true`.
    pub water_spec: Option<super::water::WaterUpgradeSpec>,
}

/// Queued zero-despawn in-place update for a live `MaterialBrush` entity.
#[derive(Component, Debug, Clone)]
pub struct PendingMaterialBrushInPlaceUpdate {
    /// Updated brush radius in meters.
    pub brush_radius: f32,
    /// Updated target material ID.
    pub target_material_id: Option<String>,
    /// Updated brush strokes.
    pub strokes: Vec<TwinBrushStroke>,
    /// Whether `NotShadowReceiver` should be present on root and child parts.
    pub suppress_receive_shadows: bool,
    /// Rebuilt partition list (index 0 = root entity, `1..` = child sub-entities).
    pub parts: Vec<PendingMaterialBrushPart>,
}

fn read_terrain_height_scale(node: &TwinSceneNode) -> f32 {
    for key in [
        "heightmapMaxHeight",
        "heightScale",
        "height-scale",
        "height_scale",
        "maxHeight",
    ] {
        if let Some(val) = node.extra_props.get(key) {
            let v = match val {
                TwinPropValue::Float(f) => *f as f32,
                TwinPropValue::Int(i) => *i as f32,
                TwinPropValue::Str(s) => s.trim().parse::<f32>().unwrap_or(100.0),
                _ => continue,
            };
            if v.is_finite() {
                return v.clamp(0.1, 2000.0);
            }
        }
    }
    100.0
}

fn read_terrain_flat_datum(node: &TwinSceneNode) -> bool {
    match node.extra_props.get("terrainMode") {
        Some(TwinPropValue::Str(s)) => s.trim().eq_ignore_ascii_case("flat"),
        _ => false,
    }
}

fn read_terrain_seed(node: &TwinSceneNode) -> u32 {
    for key in ["terrainSeed", "terrain-seed", "terrain_seed"] {
        if let Some(val) = node.extra_props.get(key) {
            let parsed = match val {
                TwinPropValue::Int(i) if *i >= 0 => Some(*i as u32),
                TwinPropValue::Float(f) if f.is_finite() && *f >= 0.0 => Some(*f as u32),
                TwinPropValue::Str(s) => s.trim().parse::<u32>().ok(),
                _ => None,
            };
            if let Some(seed) = parsed {
                return seed;
            }
        }
    }
    0
}

fn read_terrain_json_path(node: &TwinSceneNode) -> Option<String> {
    for key in ["terrain-json-path", "terrainJsonPath"] {
        if let Some(TwinPropValue::Str(s)) = node.extra_props.get(key) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

fn terrain_hash_u32(ix: i32, iz: i32, seed: u32) -> u32 {
    let mut h = (ix as u32)
        .wrapping_mul(374_761_393)
        .wrapping_add((iz as u32).wrapping_mul(668_265_263))
        .wrapping_add(seed.wrapping_mul(2_246_822_519));
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    h ^ (h >> 16)
}

fn terrain_hash(ix: i32, iz: i32, seed: u32) -> f32 {
    (terrain_hash_u32(ix, iz, seed) & 0x00ff_ffff) as f32 / 16_777_216.0
}

/// 2D C2-smooth gradient Perlin noise returning `(value_in_0_1, dval_dx, dval_dz)`
/// for analytical slope-damped hydraulic erosion synthesis without grid aliasing.
fn terrain_grad_noise_deriv(x: f32, z: f32, seed: u32) -> (f32, f32, f32) {
    const GRADS: [[f32; 2]; 8] = [
        [1.0, 0.0],
        [-1.0, 0.0],
        [0.0, 1.0],
        [0.0, -1.0],
        [0.707_106_77, 0.707_106_77],
        [-0.707_106_77, 0.707_106_77],
        [0.707_106_77, -0.707_106_77],
        [-0.707_106_77, -0.707_106_77],
    ];
    let ix = x.floor() as i32;
    let iz = z.floor() as i32;
    let fx = x - ix as f32;
    let fz = z - iz as f32;

    let ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
    let uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0);
    let dux = 30.0 * fx * fx * (fx - 1.0) * (fx - 1.0);
    let duz = 30.0 * fz * fz * (fz - 1.0) * (fz - 1.0);

    let g00 = GRADS[(terrain_hash_u32(ix, iz, seed) & 7) as usize];
    let g10 = GRADS[(terrain_hash_u32(ix + 1, iz, seed) & 7) as usize];
    let g01 = GRADS[(terrain_hash_u32(ix, iz + 1, seed) & 7) as usize];
    let g11 = GRADS[(terrain_hash_u32(ix + 1, iz + 1, seed) & 7) as usize];

    let n00 = g00[0] * fx + g00[1] * fz;
    let n10 = g10[0] * (fx - 1.0) + g10[1] * fz;
    let n01 = g01[0] * fx + g01[1] * (fz - 1.0);
    let n11 = g11[0] * (fx - 1.0) + g11[1] * (fz - 1.0);

    let k0 = n00;
    let k1 = n10 - n00;
    let k2 = n01 - n00;
    let k3 = n00 - n10 - n01 + n11;

    let val = (k0 + k1 * ux + k2 * uz + k3 * ux * uz) * 0.707_106_77 + 0.5;
    let gx0 = g00[0]
        + (g10[0] - g00[0]) * ux
        + (g01[0] - g00[0]) * uz
        + (g00[0] - g10[0] - g01[0] + g11[0]) * ux * uz;
    let gz0 = g00[1]
        + (g10[1] - g00[1]) * ux
        + (g01[1] - g00[1]) * uz
        + (g00[1] - g10[1] - g01[1] + g11[1]) * ux * uz;
    let dx = (gx0 + dux * (k1 + k3 * uz)) * 0.707_106_77;
    let dz = (gz0 + duz * (k2 + k3 * ux)) * 0.707_106_77;
    (val.clamp(0.0, 1.0), dx, dz)
}

fn terrain_noise2(x: f32, z: f32, seed: u32) -> f32 {
    let ix = x.floor() as i32;
    let iz = z.floor() as i32;
    let fx = x - ix as f32;
    let fz = z - iz as f32;
    let sx = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
    let sz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0);
    let a = terrain_hash(ix, iz, seed);
    let b = terrain_hash(ix + 1, iz, seed);
    let c = terrain_hash(ix, iz + 1, seed);
    let d = terrain_hash(ix + 1, iz + 1, seed);
    let ab = a + (b - a) * sx;
    let cd = c + (d - c) * sx;
    ab + (cd - ab) * sz
}

fn terrain_fbm(mut x: f32, mut z: f32, octaves: u32, seed: u32) -> f32 {
    let mut amp = 0.5_f32;
    let mut norm = 0.0_f32;
    let mut sum = 0.0_f32;
    for oct in 0..octaves {
        sum += amp * terrain_noise2(x, z, seed.wrapping_add(oct * 131));
        norm += amp;
        let rx = 0.80 * x - 0.60 * z;
        let rz = 0.60 * x + 0.80 * z;
        x = rx * 2.03 + 19.7;
        z = rz * 2.03 + 11.3;
        amp *= 0.5;
    }
    if norm > 0.0 { sum / norm } else { 0.5 }
}

/// Analytical slope-damped erosion FBM: steep accumulated gradients attenuate higher octaves
/// (`1 / (1 + k * |∇h|^2)`), producing natural eroded talus slopes and carved drainage valleys.
fn terrain_eroded_fbm(mut x: f32, mut z: f32, octaves: u32, seed: u32) -> f32 {
    let mut amp = 0.52_f32;
    let mut norm = 0.0_f32;
    let mut sum = 0.0_f32;
    let mut acc_dx = 0.0_f32;
    let mut acc_dz = 0.0_f32;
    for oct in 0..octaves {
        let (n, dx, dz) = terrain_grad_noise_deriv(x, z, seed.wrapping_add(oct * 149));
        acc_dx += dx;
        acc_dz += dz;
        let slope_damp = 1.0 / (1.0 + 0.85 * (acc_dx * acc_dx + acc_dz * acc_dz));
        sum += amp * n * slope_damp;
        norm += amp;
        let rx = 0.80 * x - 0.60 * z;
        let rz = 0.60 * x + 0.80 * z;
        x = rx * 2.04 + 17.3;
        z = rz * 2.04 - 13.1;
        amp *= 0.49;
    }
    if norm > 0.0 {
        (sum / norm).clamp(0.0, 1.0)
    } else {
        0.5
    }
}

fn terrain_ridged(mut x: f32, mut z: f32, octaves: u32, seed: u32) -> f32 {
    let mut amp = 0.5_f32;
    let mut norm = 0.0_f32;
    let mut sum = 0.0_f32;
    let mut weight = 1.0_f32;
    for oct in 0..octaves {
        let (n, _, _) = terrain_grad_noise_deriv(x, z, seed.wrapping_add(oct * 157));
        let ridge = (1.0 - (n * 2.0 - 1.0).abs()).clamp(0.0, 1.0);
        let signal = ridge * ridge * weight;
        weight = (signal * 1.85).clamp(0.18, 1.0);
        sum += signal * amp;
        norm += amp;
        let rx = 0.80 * x - 0.60 * z;
        let rz = 0.60 * x + 0.80 * z;
        x = rx * 2.07 + 23.1;
        z = rz * 2.07 + 7.9;
        amp *= 0.5;
    }
    if norm > 0.0 {
        (sum / norm).clamp(0.0, 1.0)
    } else {
        0.5
    }
}

fn lerp_linear_rgb(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    let k = t.clamp(0.0, 1.0);
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

/// Evaluates our multi-scale domain-warped tectonic + analytical erosion alpine terrain algorithm.
///
/// Uses C2 gradient noise, double domain warping, slope-damped hydraulic erosion FBM, and ridged
/// multifractal mountain crests while preserving a clear central meadow basin (`r <= flat_inner`).
#[must_use]
pub fn evaluate_default_alpine_relief(
    x: f32,
    z: f32,
    width: f32,
    height: f32,
    height_scale: f32,
) -> f32 {
    evaluate_alpine_relief_with_seed(x, z, width, height, height_scale, 0)
}

/// Seeded variant of [`evaluate_default_alpine_relief`]. `seed == 0` matches the canonical default
/// alpine relief bit-for-bit; non-zero seeds deterministically shift and rotate the mountain chains.
#[must_use]
pub fn evaluate_alpine_relief_with_seed(
    x: f32,
    z: f32,
    width: f32,
    height: f32,
    height_scale: f32,
    seed: u32,
) -> f32 {
    let safe_scale = if height_scale.is_finite() {
        height_scale.max(0.0)
    } else {
        100.0
    };
    if safe_scale <= 0.001 {
        return 0.0;
    }
    let min_span = width.abs().min(height.abs()).max(10.0);
    let flat_inner = (min_span * 0.05).clamp(5.0, 16.0);
    let flat_outer = (min_span * 0.16).clamp(18.0, 68.0);
    let r = (x * x + z * z).sqrt();
    if r <= flat_inner {
        return 0.0;
    }

    let t_raw = ((r - flat_inner) / (flat_outer - flat_inner).max(1.0)).clamp(0.0, 1.0);
    let radial_mask = t_raw * t_raw * (3.0 - 2.0 * t_raw);
    let dir_dot = (x * 0.65 + z * 0.76) / r.max(1e-3);
    let pass_atten = 1.0 - 0.52 * ((dir_dot - 0.12) / 0.88).clamp(0.0, 1.0);
    let back_sector = ((-dir_dot + 0.15) / 1.15).clamp(0.0, 1.0);
    let peak_ring =
        (((r - 36.0) / 34.0).clamp(0.0, 1.0)) * (1.0 - ((r - 240.0) / 180.0).clamp(0.0, 1.0));

    let seed_off = seed.wrapping_mul(977);
    let (sx, sz) = if seed == 0 {
        (x, z)
    } else {
        let ang = (seed as f32) * 1.17;
        let (sa, ca) = ang.sin_cos();
        (
            x * ca - z * sa + ((seed % 11) as f32 - 5.0) * 37.0,
            x * sa + z * ca + (((seed / 3) % 11) as f32 - 5.0) * 41.0,
        )
    };

    // Double domain warp for sinuous tectonic mountain chains and incised valleys.
    let warp1_x = sx
        + (terrain_eroded_fbm(sx * 0.0038, sz * 0.0038, 3, 17_u32.wrapping_add(seed_off)) - 0.5)
            * 48.0;
    let warp1_z = sz
        + (terrain_eroded_fbm(
            sx * 0.0038 + 13.7,
            sz * 0.0038 - 8.3,
            3,
            43_u32.wrapping_add(seed_off),
        ) - 0.5)
            * 48.0;
    let warp2_x = warp1_x
        + (terrain_fbm(
            warp1_x * 0.0095,
            warp1_z * 0.0095,
            2,
            61_u32.wrapping_add(seed_off),
        ) - 0.5)
            * 18.0;
    let warp2_z = warp1_z
        + (terrain_fbm(
            warp1_x * 0.0095 - 5.1,
            warp1_z * 0.0095 + 9.4,
            2,
            89_u32.wrapping_add(seed_off),
        ) - 0.5)
            * 18.0;

    let eroded_mass = terrain_eroded_fbm(
        warp2_x * 0.0048,
        warp2_z * 0.0048,
        5,
        31_u32.wrapping_add(seed_off),
    );
    let tectonic_ridges = terrain_ridged(
        warp2_x * 0.0092,
        warp2_z * 0.0092,
        5,
        73_u32.wrapping_add(seed_off),
    );
    // Secondary gully incision carves smooth drainage channels down mountain flanks.
    let gully_wave = terrain_ridged(
        warp1_x * 0.017,
        warp1_z * 0.017,
        3,
        193_u32.wrapping_add(seed_off),
    );
    let foothills = terrain_eroded_fbm(sx * 0.016, sz * 0.016, 3, 131_u32.wrapping_add(seed_off));

    let base_shape =
        (0.32 * eroded_mass + 0.50 * tectonic_ridges.powf(0.95) + 0.18 * foothills).clamp(0.0, 1.0);
    let carved_shape = (base_shape - 0.08 * (1.0 - gully_wave) * base_shape).clamp(0.0, 1.0);
    let mountain_lift = carved_shape * (1.0 + 0.24 * back_sector * peak_ring);
    mountain_lift.clamp(0.0, 1.08) * safe_scale * radial_mask * pass_atten
}

/// Returns `true` if `(px, pz)` lies inside the 2D polygon `[x, _, z]` using ray casting.
#[must_use]
pub fn point_in_polygon_xz(px: f64, pz: f64, polygon: &[[f64; 3]]) -> bool {
    if polygon.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = polygon.len() - 1;
    for i in 0..polygon.len() {
        let xi = polygon[i][0];
        let zi = polygon[i][2];
        let xj = polygon[j][0];
        let zj = polygon[j][2];
        let intersects =
            ((zi > pz) != (zj > pz)) && (px < (xj - xi) * (pz - zi) / ((zj - zi) + 1e-12) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn distance_to_polygon_edges_xz(px: f64, pz: f64, polygon: &[[f64; 3]]) -> f64 {
    if polygon.len() < 2 {
        return f64::INFINITY;
    }
    let mut best_sq = f64::INFINITY;
    for i in 0..polygon.len() {
        let a = polygon[i];
        let b = polygon[(i + 1) % polygon.len()];
        let abx = b[0] - a[0];
        let abz = b[2] - a[2];
        let len_sq = abx * abx + abz * abz;
        let t = if len_sq > 1e-12 {
            (((px - a[0]) * abx + (pz - a[2]) * abz) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let cx = a[0] + abx * t;
        let cz = a[2] + abz * t;
        let d_sq = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
        best_sq = best_sq.min(d_sq);
    }
    best_sq.sqrt()
}

#[inline]
fn decode_f16_clamped_unit(bits: u16) -> f32 {
    let sign = (bits >> 15) & 1;
    let exp = u32::from((bits >> 10) & 0x1F);
    let mant = u32::from(bits & 0x03FF);
    if sign != 0 {
        return 0.0;
    }
    if exp == 0 {
        if mant == 0 {
            return 0.0;
        }
        return ((mant as f32) * 2.0_f32.powi(-24)).clamp(0.0, 1.0);
    }
    if exp == 31 {
        return if mant == 0 { 1.0 } else { 0.0 };
    }
    let f32_bits = ((exp + 127 - 15) << 23) | (mant << 13);
    f32::from_bits(f32_bits).clamp(0.0, 1.0)
}

#[inline]
fn decode_f32_clamped_unit(bytes: [u8; 4]) -> f32 {
    let val = f32::from_le_bytes(bytes);
    if val.is_finite() {
        val.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn sample_raw_heightmap_bytes(
    data: &[u8],
    w: usize,
    h: usize,
    format: TextureFormat,
    u: f32,
    v: f32,
) -> Option<f32> {
    if w == 0 || h == 0 || data.is_empty() {
        return None;
    }
    let su = if u.is_finite() {
        u.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let sv = if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let px = (su * (w.saturating_sub(1) as f32)).min((w - 1) as f32);
    let py = (sv * (h.saturating_sub(1) as f32)).min((h - 1) as f32);
    let x0 = px.floor() as usize;
    let y0 = py.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = px - x0 as f32;
    let fy = py - y0 as f32;

    let read_px = |x: usize, y: usize| -> f32 {
        let idx = y.saturating_mul(w).saturating_add(x);
        match format {
            TextureFormat::Rgba8Unorm | TextureFormat::Rgba8UnormSrgb => {
                let off = idx.saturating_mul(4);
                if off.saturating_add(2) < data.len() {
                    let r = f32::from(data[off]) / 255.0;
                    let g = f32::from(data[off + 1]) / 255.0;
                    let b = f32::from(data[off + 2]) / 255.0;
                    0.299 * r + 0.587 * g + 0.114 * b
                } else {
                    0.0
                }
            }
            TextureFormat::Bgra8Unorm | TextureFormat::Bgra8UnormSrgb => {
                let off = idx.saturating_mul(4);
                if off.saturating_add(2) < data.len() {
                    let b = f32::from(data[off]) / 255.0;
                    let g = f32::from(data[off + 1]) / 255.0;
                    let r = f32::from(data[off + 2]) / 255.0;
                    0.299 * r + 0.587 * g + 0.114 * b
                } else {
                    0.0
                }
            }
            TextureFormat::Rgba16Unorm => {
                let off = idx.saturating_mul(8);
                if off.saturating_add(5) < data.len() {
                    let r = f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65535.0;
                    let g = f32::from(u16::from_le_bytes([data[off + 2], data[off + 3]])) / 65535.0;
                    let b = f32::from(u16::from_le_bytes([data[off + 4], data[off + 5]])) / 65535.0;
                    0.299 * r + 0.587 * g + 0.114 * b
                } else {
                    0.0
                }
            }
            TextureFormat::R8Unorm => data.get(idx).map_or(0.0, |b| f32::from(*b) / 255.0),
            TextureFormat::Rg8Unorm => data
                .get(idx.saturating_mul(2))
                .map_or(0.0, |b| f32::from(*b) / 255.0),
            TextureFormat::R16Unorm => {
                let off = idx.saturating_mul(2);
                if off.saturating_add(1) < data.len() {
                    f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65535.0
                } else {
                    0.0
                }
            }
            TextureFormat::Rg16Unorm => {
                let off = idx.saturating_mul(4);
                if off.saturating_add(1) < data.len() {
                    f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65535.0
                } else {
                    0.0
                }
            }
            TextureFormat::R16Float => {
                let off = idx.saturating_mul(2);
                if off.saturating_add(1) < data.len() {
                    decode_f16_clamped_unit(u16::from_le_bytes([data[off], data[off + 1]]))
                } else {
                    0.0
                }
            }
            TextureFormat::Rg16Float => {
                let off = idx.saturating_mul(4);
                if off.saturating_add(1) < data.len() {
                    decode_f16_clamped_unit(u16::from_le_bytes([data[off], data[off + 1]]))
                } else {
                    0.0
                }
            }
            TextureFormat::Rgba16Float => {
                let off = idx.saturating_mul(8);
                if off.saturating_add(5) < data.len() {
                    let r = decode_f16_clamped_unit(u16::from_le_bytes([data[off], data[off + 1]]));
                    let g =
                        decode_f16_clamped_unit(u16::from_le_bytes([data[off + 2], data[off + 3]]));
                    let b =
                        decode_f16_clamped_unit(u16::from_le_bytes([data[off + 4], data[off + 5]]));
                    (0.299 * r + 0.587 * g + 0.114 * b).clamp(0.0, 1.0)
                } else {
                    0.0
                }
            }
            TextureFormat::R32Float => {
                let off = idx.saturating_mul(4);
                if off.saturating_add(3) < data.len() {
                    decode_f32_clamped_unit([
                        data[off],
                        data[off + 1],
                        data[off + 2],
                        data[off + 3],
                    ])
                } else {
                    0.0
                }
            }
            TextureFormat::Rg32Float => {
                let off = idx.saturating_mul(8);
                if off.saturating_add(3) < data.len() {
                    decode_f32_clamped_unit([
                        data[off],
                        data[off + 1],
                        data[off + 2],
                        data[off + 3],
                    ])
                } else {
                    0.0
                }
            }
            TextureFormat::Rgba32Float => {
                let off = idx.saturating_mul(16);
                if off.saturating_add(11) < data.len() {
                    let r = decode_f32_clamped_unit([
                        data[off],
                        data[off + 1],
                        data[off + 2],
                        data[off + 3],
                    ]);
                    let g = decode_f32_clamped_unit([
                        data[off + 4],
                        data[off + 5],
                        data[off + 6],
                        data[off + 7],
                    ]);
                    let b = decode_f32_clamped_unit([
                        data[off + 8],
                        data[off + 9],
                        data[off + 10],
                        data[off + 11],
                    ]);
                    (0.299 * r + 0.587 * g + 0.114 * b).clamp(0.0, 1.0)
                } else {
                    0.0
                }
            }
            _ => {
                let bpp = (data.len() / w.saturating_mul(h).max(1)).max(1);
                data.get(idx.saturating_mul(bpp))
                    .map_or(0.0, |b| f32::from(*b) / 255.0)
            }
        }
    };

    let h00 = read_px(x0, y0);
    let h10 = read_px(x1, y0);
    let h01 = read_px(x0, y1);
    let h11 = read_px(x1, y1);
    let hx0 = h00 + (h10 - h00) * fx;
    let hx1 = h01 + (h11 - h01) * fx;
    Some(hx0 + (hx1 - hx0) * fy)
}

fn sample_image_normalized_height(image: &Image, u: f32, v: f32) -> Option<f32> {
    let data = image.data.as_ref()?;
    let w = image.texture_descriptor.size.width as usize;
    let h = image.texture_descriptor.size.height as usize;
    sample_raw_heightmap_bytes(data, w, h, image.texture_descriptor.format, u, v)
}

#[inline]
fn catmull_rom(p0: f32, p1: f32, p2: f32, p3: f32, t: f32) -> f32 {
    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * ((2.0 * p1)
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)
}

fn read_heightmap_pixel(
    data: &[u8],
    w: usize,
    h: usize,
    format: TextureFormat,
    x: usize,
    y: usize,
) -> f32 {
    let cx = x.min(w.saturating_sub(1));
    let cy = y.min(h.saturating_sub(1));
    let idx = cy.saturating_mul(w).saturating_add(cx);
    match format {
        TextureFormat::Rgba8Unorm | TextureFormat::Rgba8UnormSrgb => {
            let off = idx.saturating_mul(4);
            if off.saturating_add(2) < data.len() {
                let r = f32::from(data[off]) / 255.0;
                let g = f32::from(data[off + 1]) / 255.0;
                let b = f32::from(data[off + 2]) / 255.0;
                0.299 * r + 0.587 * g + 0.114 * b
            } else {
                0.0
            }
        }
        TextureFormat::Bgra8Unorm | TextureFormat::Bgra8UnormSrgb => {
            let off = idx.saturating_mul(4);
            if off.saturating_add(2) < data.len() {
                let b = f32::from(data[off]) / 255.0;
                let g = f32::from(data[off + 1]) / 255.0;
                let r = f32::from(data[off + 2]) / 255.0;
                0.299 * r + 0.587 * g + 0.114 * b
            } else {
                0.0
            }
        }
        TextureFormat::Rgba16Unorm => {
            let off = idx.saturating_mul(8);
            if off.saturating_add(5) < data.len() {
                let r = f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65535.0;
                let g = f32::from(u16::from_le_bytes([data[off + 2], data[off + 3]])) / 65535.0;
                let b = f32::from(u16::from_le_bytes([data[off + 4], data[off + 5]])) / 65535.0;
                0.299 * r + 0.587 * g + 0.114 * b
            } else {
                0.0
            }
        }
        TextureFormat::R8Unorm => data.get(idx).map_or(0.0, |b| f32::from(*b) / 255.0),
        TextureFormat::Rg8Unorm => data
            .get(idx.saturating_mul(2))
            .map_or(0.0, |b| f32::from(*b) / 255.0),
        TextureFormat::R16Unorm => {
            let off = idx.saturating_mul(2);
            if off.saturating_add(1) < data.len() {
                f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65535.0
            } else {
                0.0
            }
        }
        TextureFormat::Rg16Unorm => {
            let off = idx.saturating_mul(4);
            if off.saturating_add(1) < data.len() {
                f32::from(u16::from_le_bytes([data[off], data[off + 1]])) / 65535.0
            } else {
                0.0
            }
        }
        TextureFormat::R16Float => {
            let off = idx.saturating_mul(2);
            if off.saturating_add(1) < data.len() {
                decode_f16_clamped_unit(u16::from_le_bytes([data[off], data[off + 1]]))
            } else {
                0.0
            }
        }
        TextureFormat::Rg16Float => {
            let off = idx.saturating_mul(4);
            if off.saturating_add(1) < data.len() {
                decode_f16_clamped_unit(u16::from_le_bytes([data[off], data[off + 1]]))
            } else {
                0.0
            }
        }
        TextureFormat::Rgba16Float => {
            let off = idx.saturating_mul(8);
            if off.saturating_add(5) < data.len() {
                let r = decode_f16_clamped_unit(u16::from_le_bytes([data[off], data[off + 1]]));
                let g = decode_f16_clamped_unit(u16::from_le_bytes([data[off + 2], data[off + 3]]));
                let b = decode_f16_clamped_unit(u16::from_le_bytes([data[off + 4], data[off + 5]]));
                (0.299 * r + 0.587 * g + 0.114 * b).clamp(0.0, 1.0)
            } else {
                0.0
            }
        }
        TextureFormat::R32Float => {
            let off = idx.saturating_mul(4);
            if off.saturating_add(3) < data.len() {
                decode_f32_clamped_unit([data[off], data[off + 1], data[off + 2], data[off + 3]])
            } else {
                0.0
            }
        }
        TextureFormat::Rg32Float => {
            let off = idx.saturating_mul(8);
            if off.saturating_add(3) < data.len() {
                decode_f32_clamped_unit([data[off], data[off + 1], data[off + 2], data[off + 3]])
            } else {
                0.0
            }
        }
        TextureFormat::Rgba32Float => {
            let off = idx.saturating_mul(16);
            if off.saturating_add(11) < data.len() {
                let r = decode_f32_clamped_unit([
                    data[off],
                    data[off + 1],
                    data[off + 2],
                    data[off + 3],
                ]);
                let g = decode_f32_clamped_unit([
                    data[off + 4],
                    data[off + 5],
                    data[off + 6],
                    data[off + 7],
                ]);
                let b = decode_f32_clamped_unit([
                    data[off + 8],
                    data[off + 9],
                    data[off + 10],
                    data[off + 11],
                ]);
                (0.299 * r + 0.587 * g + 0.114 * b).clamp(0.0, 1.0)
            } else {
                0.0
            }
        }
        _ => {
            let bpp = (data.len() / w.saturating_mul(h).max(1)).max(1);
            data.get(idx.saturating_mul(bpp))
                .map_or(0.0, |b| f32::from(*b) / 255.0)
        }
    }
}

fn sample_raw_heightmap_bicubic(
    data: &[u8],
    w: usize,
    h: usize,
    format: TextureFormat,
    u: f32,
    v: f32,
) -> Option<f32> {
    if w == 0 || h == 0 || data.is_empty() {
        return None;
    }
    if w < 4 || h < 4 {
        return sample_raw_heightmap_bytes(data, w, h, format, u, v);
    }
    let su = if u.is_finite() {
        u.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let sv = if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let px = (su * (w.saturating_sub(1) as f32)).min((w - 1) as f32);
    let py = (sv * (h.saturating_sub(1) as f32)).min((h - 1) as f32);
    let ix = px.floor() as isize;
    let iy = py.floor() as isize;
    let fx = px - ix as f32;
    let fy = py - iy as f32;
    let max_x = (w - 1) as isize;
    let max_y = (h - 1) as isize;

    let mut row_vals = [0.0_f32; 4];
    for (dy_idx, dy) in (-1..=2_isize).enumerate() {
        let sy = (iy + dy).clamp(0, max_y) as usize;
        let p0 = read_heightmap_pixel(data, w, h, format, (ix - 1).clamp(0, max_x) as usize, sy);
        let p1 = read_heightmap_pixel(data, w, h, format, ix.clamp(0, max_x) as usize, sy);
        let p2 = read_heightmap_pixel(data, w, h, format, (ix + 1).clamp(0, max_x) as usize, sy);
        let p3 = read_heightmap_pixel(data, w, h, format, (ix + 2).clamp(0, max_x) as usize, sy);
        row_vals[dy_idx] = catmull_rom(p0, p1, p2, p3, fx);
    }
    Some(catmull_rom(row_vals[0], row_vals[1], row_vals[2], row_vals[3], fy).clamp(0.0, 1.0))
}

fn parse_json_number_field(text: &str, key: &str) -> Option<f32> {
    let pattern = format!("\"{key}\"");
    let mut search = text;
    while let Some(idx) = search.find(&pattern) {
        let rest = &search[idx + pattern.len()..];
        if let Some(after_colon) = rest.trim_start().strip_prefix(':') {
            let after = after_colon.trim_start();
            let end = after
                .find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E')))
                .unwrap_or(after.len());
            if let Ok(val) = after[..end].parse::<f32>()
                && val.is_finite()
            {
                return Some(val);
            }
        }
        search = rest;
    }
    None
}

fn extract_json_height_grid(text: &str) -> Option<(usize, usize, Vec<f32>, Option<f32>)> {
    let trimmed = text.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return None;
    }
    let explicit_max = parse_json_number_field(trimmed, "maxHeight")
        .or_else(|| parse_json_number_field(trimmed, "heightScale"))
        .filter(|&v| v > 0.0);
    let explicit_rows = parse_json_number_field(trimmed, "rows")
        .or_else(|| parse_json_number_field(trimmed, "height"))
        .and_then(|v| (2.0..=2048.0).contains(&v).then_some(v as usize));
    let explicit_cols = parse_json_number_field(trimmed, "cols")
        .or_else(|| parse_json_number_field(trimmed, "width"))
        .and_then(|v| (2.0..=2048.0).contains(&v).then_some(v as usize));

    // Locate the array slice (either top-level `[...]` or `"heights": [...]` / `"data": [...]`).
    let array_slice = if trimmed.starts_with('[') {
        trimmed
    } else {
        let key_pos = trimmed
            .find("\"heights\"")
            .or_else(|| trimmed.find("\"data\""))
            .or_else(|| trimmed.find("\"elevation\""))?;
        let after_key = &trimmed[key_pos..];
        let bracket = after_key.find('[')?;
        &after_key[bracket..]
    };

    // Detect 2D array `[[...], [...]]` vs flat 1D array `[...]`.
    let inner = array_slice.strip_prefix('[')?.trim_start();
    if inner.starts_with('[') {
        let mut rows_vec: Vec<Vec<f32>> = Vec::new();
        let mut depth = 0_i32;
        let mut cur_row: Vec<f32> = Vec::new();
        let mut token = String::new();
        let flush_token = |tok: &mut String, dst: &mut Vec<f32>| {
            if !tok.is_empty() {
                if let Ok(v) = tok.parse::<f32>()
                    && v.is_finite()
                {
                    dst.push(v);
                }
                tok.clear();
            }
        };
        for ch in array_slice.chars() {
            match ch {
                '[' => {
                    depth += 1;
                    if depth == 2 {
                        cur_row.clear();
                    }
                }
                ']' => {
                    flush_token(&mut token, &mut cur_row);
                    if depth == 2 && !cur_row.is_empty() {
                        rows_vec.push(std::mem::take(&mut cur_row));
                    }
                    depth -= 1;
                    if depth <= 0 {
                        break;
                    }
                }
                ',' | ' ' | '\n' | '\r' | '\t' if depth >= 2 => {
                    flush_token(&mut token, &mut cur_row);
                }
                c if depth >= 2
                    && (c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E')) =>
                {
                    token.push(c);
                }
                _ => {}
            }
        }
        let rows = rows_vec.len();
        let cols = rows_vec.first().map_or(0, Vec::len);
        if rows < 2 || cols < 2 {
            return None;
        }
        let mut flat = Vec::with_capacity(rows * cols);
        for row in rows_vec {
            for c in 0..cols {
                flat.push(row.get(c).copied().unwrap_or(0.0));
            }
        }
        return Some((cols, rows, flat, explicit_max));
    }

    // Flat 1D array `[h0, h1, ...]`.
    let mut vals: Vec<f32> = Vec::new();
    let mut token = String::new();
    for ch in inner.chars() {
        match ch {
            ']' => {
                if let Ok(v) = token.parse::<f32>()
                    && v.is_finite()
                {
                    vals.push(v);
                }
                break;
            }
            ',' | ' ' | '\n' | '\r' | '\t' => {
                if !token.is_empty() {
                    if let Ok(v) = token.parse::<f32>()
                        && v.is_finite()
                    {
                        vals.push(v);
                    }
                    token.clear();
                }
            }
            c if c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E') => token.push(c),
            _ => {}
        }
    }
    if vals.len() < 4 {
        return None;
    }
    let (cols, rows) = match (explicit_cols, explicit_rows) {
        (Some(c), Some(r)) if c.saturating_mul(r) == vals.len() => (c, r),
        _ => {
            let side = vals.len().isqrt();
            if side < 2 || side * side != vals.len() {
                return None;
            }
            (side, side)
        }
    };
    Some((cols, rows, vals, explicit_max))
}

/// Owned, thread-safe heightmap pixel snapshot decoupled from Bevy's main-thread `Assets<Image>`.
#[derive(Debug, Clone)]
pub struct TerrainHeightmapSnapshot {
    width: usize,
    height: usize,
    format: TextureFormat,
    bytes: Box<[u8]>,
}

impl TerrainHeightmapSnapshot {
    /// Returns `true` when `image` has non-zero dimensions and decoded CPU pixel bytes ready to snapshot,
    /// without allocating or cloning pixel data.
    #[must_use]
    pub fn is_image_ready(image: &Image) -> bool {
        image.texture_descriptor.size.width > 0
            && image.texture_descriptor.size.height > 0
            && image.data.as_ref().is_some_and(|d| !d.is_empty())
    }

    /// Extracts a self-contained heightmap snapshot from a decoded Bevy [`Image`], returning `None`
    /// if dimensions are zero or pixel bytes are not yet available.
    #[must_use]
    pub fn from_image(image: &Image) -> Option<Self> {
        if !Self::is_image_ready(image) {
            return None;
        }
        let data = image.data.as_ref()?;
        let width = image.texture_descriptor.size.width as usize;
        let height = image.texture_descriptor.size.height as usize;
        Some(Self {
            width,
            height,
            format: image.texture_descriptor.format,
            bytes: data.as_slice().into(),
        })
    }

    /// Decodes a Mapbox Terrain-RGB or AWS Terrarium encoded RGBA8/RGB8 image into a normalized
    /// `R32Float` heightmap snapshot using [`crate::gis::terrain_gis::decode_terrain_rgb_height`] (`DEF-TWIN-04`).
    ///
    /// Returns `(snapshot, elevation_range_meters)`.
    #[must_use]
    pub fn from_terrain_rgb_image(
        image: &Image,
        encoding: crate::gis::terrain_gis::TerrainRgbEncoding,
    ) -> Option<(Self, f32)> {
        if !Self::is_image_ready(image) {
            return None;
        }
        let data = image.data.as_ref()?;
        let width = image.texture_descriptor.size.width as usize;
        let height = image.texture_descriptor.size.height as usize;
        let pixel_count = width.checked_mul(height)?;
        let stride = match image.texture_descriptor.format {
            TextureFormat::Rgba8Unorm
            | TextureFormat::Rgba8UnormSrgb
            | TextureFormat::Bgra8Unorm
            | TextureFormat::Bgra8UnormSrgb => 4_usize,
            _ => return None,
        };
        if data.len() < pixel_count.checked_mul(stride)? {
            return None;
        }
        let is_bgra = matches!(
            image.texture_descriptor.format,
            TextureFormat::Bgra8Unorm | TextureFormat::Bgra8UnormSrgb
        );
        let mut meters = Vec::with_capacity(pixel_count);
        let mut min_m = f32::INFINITY;
        let mut max_m = f32::NEG_INFINITY;
        for chunk in data.chunks_exact(stride).take(pixel_count) {
            let (r, g, b) = if is_bgra {
                (chunk[2], chunk[1], chunk[0])
            } else {
                (chunk[0], chunk[1], chunk[2])
            };
            let h = crate::gis::terrain_gis::decode_terrain_rgb_height(encoding, r, g, b);
            if h.is_finite() {
                min_m = min_m.min(h);
                max_m = max_m.max(h);
                meters.push(h);
            } else {
                meters.push(0.0);
            }
        }
        if !min_m.is_finite() || !max_m.is_finite() {
            return None;
        }
        let range = (max_m - min_m).max(1e-3);
        let mut out_bytes = Vec::with_capacity(pixel_count * 4);
        for h in meters {
            let norm = ((h - min_m) / range).clamp(0.0, 1.0);
            out_bytes.extend_from_slice(&norm.to_le_bytes());
        }
        Some((
            Self {
                width,
                height,
                format: TextureFormat::R32Float,
                bytes: out_bytes.into_boxed_slice(),
            },
            range,
        ))
    }

    /// Parses a ShanHaiBi `高度Json路径` (`terrain-json-path`) JSON heightfield payload into a
    /// normalized `R32Float` [`Self`] snapshot and optional effective height scale in meters.
    #[must_use]
    pub fn from_json_bytes(raw: &[u8]) -> Option<(Self, Option<f32>)> {
        let text = std::str::from_utf8(raw).ok()?;
        let (width, height, values, explicit_max) = extract_json_height_grid(text)?;
        let mut min_v = f32::INFINITY;
        let mut max_v = f32::NEG_INFINITY;
        for &v in &values {
            if v.is_finite() {
                min_v = min_v.min(v);
                max_v = max_v.max(v);
            }
        }
        if !min_v.is_finite() || !max_v.is_finite() {
            return None;
        }
        // If values are already in [0, 1], preserve them directly so caller's height_scale applies;
        // otherwise normalize to [0, 1] and report the effective vertical range as scale.
        let already_unit = min_v >= -1e-4 && max_v <= 1.0001;
        let span = (max_v - min_v).max(1e-5);
        let mut bytes = Vec::with_capacity(values.len() * 4);
        for &v in &values {
            let norm = if already_unit {
                v.clamp(0.0, 1.0)
            } else {
                ((v - min_v) / span).clamp(0.0, 1.0)
            };
            bytes.extend_from_slice(&norm.to_le_bytes());
        }
        let inferred_scale = explicit_max.or_else(|| (!already_unit).then_some(span.max(1.0)));
        Some((
            Self {
                width,
                height,
                format: TextureFormat::R32Float,
                bytes: bytes.into_boxed_slice(),
            },
            inferred_scale,
        ))
    }

    /// Bilinearly samples normalized `[0.0, 1.0]` height at `(u, v)`.
    #[must_use]
    pub fn sample_normalized(&self, u: f32, v: f32) -> f32 {
        sample_raw_heightmap_bytes(&self.bytes, self.width, self.height, self.format, u, v)
            .unwrap_or(0.0)
    }

    /// Catmull-Rom bicubically samples normalized `[0.0, 1.0]` height at `(u, v)` for smooth
    /// artifact-free terrain contours (falling back to bilinear when dimensions are `< 4`).
    #[must_use]
    pub fn sample_bicubic_normalized(&self, u: f32, v: f32) -> f32 {
        sample_raw_heightmap_bicubic(&self.bytes, self.width, self.height, self.format, u, v)
            .unwrap_or(0.0)
    }
}

/// Pre-validated polygon flattening zone with padded XZ bounding box for O(1) vertex rejection.
#[derive(Debug, Clone)]
pub struct PreparedFlattenZone {
    polygon: Vec<[f64; 3]>,
    target_y: f32,
    padded_min_x: f64,
    padded_max_x: f64,
    padded_min_z: f64,
    padded_max_z: f64,
}

impl PreparedFlattenZone {
    /// Filters valid [`TwinTerrainFlattenZone`] items and precomputes `2.5m`-padded XZ bounds.
    #[must_use]
    pub fn prepare_list(zones: &[TwinTerrainFlattenZone]) -> Vec<Self> {
        let pad = f64::from(FLATTEN_SKIRT_BLEND_RADIUS) + 1e-4;
        let mut prepared = Vec::with_capacity(zones.len());
        for zone in zones {
            if zone.polygon.len() < 3
                || !zone.height_offset.is_finite()
                || zone
                    .polygon
                    .iter()
                    .any(|pt| !pt.iter().all(|v| v.is_finite()))
            {
                continue;
            }
            let mut min_x = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut min_z = f64::INFINITY;
            let mut max_z = f64::NEG_INFINITY;
            for pt in &zone.polygon {
                min_x = min_x.min(pt[0]);
                max_x = max_x.max(pt[0]);
                min_z = min_z.min(pt[2]);
                max_z = max_z.max(pt[2]);
            }
            prepared.push(Self {
                polygon: zone.polygon.clone(),
                target_y: zone.height_offset as f32,
                padded_min_x: min_x - pad,
                padded_max_x: max_x + pad,
                padded_min_z: min_z - pad,
                padded_max_z: max_z + pad,
            });
        }
        prepared
    }
}

/// Applies pre-validated [`PreparedFlattenZone`] polygons with `2.5m` smoothstep exterior skirts.
#[must_use]
pub fn apply_prepared_flatten_zones(
    x: f32,
    z: f32,
    mut y: f32,
    zones: &[PreparedFlattenZone],
) -> f32 {
    if zones.is_empty() {
        return y;
    }
    let px = f64::from(x);
    let pz = f64::from(z);
    for zone in zones {
        if px < zone.padded_min_x
            || px > zone.padded_max_x
            || pz < zone.padded_min_z
            || pz > zone.padded_max_z
        {
            continue;
        }
        if point_in_polygon_xz(px, pz, &zone.polygon) {
            y = zone.target_y;
        } else {
            let edge_dist = distance_to_polygon_edges_xz(px, pz, &zone.polygon) as f32;
            if edge_dist < FLATTEN_SKIRT_BLEND_RADIUS {
                let t = (edge_dist / FLATTEN_SKIRT_BLEND_RADIUS).clamp(0.0, 1.0);
                let smooth = 1.0 - (t * t * (3.0 - 2.0 * t));
                y += (zone.target_y - y) * smooth;
            }
        }
    }
    y
}

fn apply_flatten_zones(
    x: f32,
    z: f32,
    mut y: f32,
    flatten_zones: &[TwinTerrainFlattenZone],
) -> f32 {
    for zone in flatten_zones {
        if zone.polygon.len() < 3
            || !zone.height_offset.is_finite()
            || zone
                .polygon
                .iter()
                .any(|pt| !pt.iter().all(|v| v.is_finite()))
        {
            continue;
        }
        let target_y = zone.height_offset as f32;
        if point_in_polygon_xz(f64::from(x), f64::from(z), &zone.polygon) {
            y = target_y;
        } else {
            let edge_dist =
                distance_to_polygon_edges_xz(f64::from(x), f64::from(z), &zone.polygon) as f32;
            if edge_dist < FLATTEN_SKIRT_BLEND_RADIUS {
                let t = (edge_dist / FLATTEN_SKIRT_BLEND_RADIUS).clamp(0.0, 1.0);
                let smooth = 1.0 - (t * t * (3.0 - 2.0 * t));
                y += (target_y - y) * smooth;
            }
        }
    }
    y
}

#[inline]
fn sculpt_brush_falloff(dx: f32, dz: f32, radius: f32, softness: f32, square: bool) -> f32 {
    if dx >= radius || dz >= radius {
        return 0.0;
    }
    let dist = if square { dx.max(dz) } else { dx.hypot(dz) };
    if dist >= radius {
        return 0.0;
    }
    let norm_d = (dist / radius).clamp(0.0, 1.0);
    let soft = softness.clamp(0.05, 1.0);
    let inner = (1.0 - soft).clamp(0.0, 0.95);
    let t = if norm_d <= inner {
        0.0
    } else {
        ((norm_d - inner) / (1.0 - inner).max(0.05)).clamp(0.0, 1.0)
    };
    1.0 - t * t * (3.0 - 2.0 * t)
}

fn apply_sculpt_stamps(x: f32, z: f32, mut y: f32, stamps: &[TerrainSculptStamp]) -> f32 {
    for st in stamps {
        if !st.x.is_finite()
            || !st.z.is_finite()
            || !st.radius.is_finite()
            || !st.delta_y.is_finite()
            || !st.softness.is_finite()
        {
            continue;
        }
        let r = st.radius.abs().max(0.25);
        let falloff = sculpt_brush_falloff(
            (x - st.x).abs(),
            (z - st.z).abs(),
            r,
            st.softness,
            st.square,
        );
        if falloff > 0.0 {
            y += st.delta_y * falloff;
        }
    }
    y
}

#[inline]
fn resolve_terrain_inv_affine(
    world_affine: bevy::math::Affine3A,
) -> (bevy::math::Affine3A, f32, f32) {
    let det = world_affine.matrix3.determinant();
    if det.is_finite() && det.abs() >= 1e-18 {
        let sx = world_affine.matrix3.x_axis.length();
        let sz = world_affine.matrix3.z_axis.length();
        let sy = world_affine.matrix3.y_axis.length();
        let avg_xz = if sx.is_finite() && sz.is_finite() {
            (0.5 * (sx + sz)).max(1e-4)
        } else {
            1.0
        };
        let scale_y = if sy.is_finite() { sy.max(1e-4) } else { 1.0 };
        (world_affine.inverse(), avg_xz, scale_y)
    } else {
        let origin = Vec3::from(world_affine.translation);
        let safe_origin = if origin.is_finite() {
            origin
        } else {
            Vec3::ZERO
        };
        (
            bevy::math::Affine3A::from_translation(-safe_origin),
            1.0,
            1.0,
        )
    }
}

#[inline]
fn world_xz_to_local_xz(inv_affine: bevy::math::Affine3A, wx: f32, wz: f32) -> (f32, f32) {
    let ro = inv_affine.transform_point3(Vec3::new(wx, 0.0, wz));
    let rd = inv_affine.transform_vector3(Vec3::Y);
    if ro.is_finite() && rd.is_finite() && rd.y.abs() > 1e-6 {
        let t = -ro.y / rd.y;
        (ro.x + t * rd.x, ro.z + t * rd.z)
    } else {
        (ro.x, ro.z)
    }
}

fn parse_terrain_sculpt_commands(
    node: &TwinSceneNode,
    world_affine: bevy::math::Affine3A,
) -> Vec<TerrainSculptCommand> {
    let Some(TwinPropValue::FloatList(vals)) = node.extra_props.get("sculptStamps") else {
        return Vec::new();
    };
    let (inv_affine, avg_xz_scale, scale_y) = resolve_terrain_inv_affine(world_affine);
    let mut out = Vec::with_capacity(vals.len() / 6);
    for chunk in vals.as_chunks::<6>().0 {
        if !chunk.iter().all(|v| v.is_finite()) {
            continue;
        }
        let code = chunk[5].round() as i32;
        let (kind, square) = match code {
            0 => (TerrainSculptKind::Displace, false),
            1 => (TerrainSculptKind::Displace, true),
            2 => (TerrainSculptKind::Smooth, false),
            3 => (TerrainSculptKind::Smooth, true),
            4 => (TerrainSculptKind::Flatten, false),
            5 => (TerrainSculptKind::Flatten, true),
            6 => (TerrainSculptKind::Hole, false),
            7 => (TerrainSculptKind::Hole, true),
            _ if code < 0 => (TerrainSculptKind::Displace, false),
            _ => (TerrainSculptKind::Displace, (code & 1) != 0),
        };
        let wx = chunk[0] as f32;
        let wz = chunk[1] as f32;
        let raw_val = chunk[3] as f32;
        let (lx, lz, value) = match kind {
            TerrainSculptKind::Displace => {
                let (lx, lz) = world_xz_to_local_xz(inv_affine, wx, wz);
                (lx, lz, (raw_val / scale_y).clamp(-500.0, 500.0))
            }
            TerrainSculptKind::Smooth => {
                let (lx, lz) = world_xz_to_local_xz(inv_affine, wx, wz);
                (lx, lz, raw_val.abs().clamp(0.05, 1.0))
            }
            TerrainSculptKind::Flatten => {
                let local_pt = inv_affine.transform_point3(Vec3::new(wx, raw_val, wz));
                (local_pt.x, local_pt.z, local_pt.y.clamp(-2000.0, 2000.0))
            }
            TerrainSculptKind::Hole => {
                let (lx, lz) = world_xz_to_local_xz(inv_affine, wx, wz);
                (lx, lz, if raw_val < 0.0 { -1.0 } else { 1.0 })
            }
        };
        if !lx.is_finite() || !lz.is_finite() || !value.is_finite() {
            continue;
        }
        out.push(TerrainSculptCommand {
            x: lx,
            z: lz,
            radius: ((chunk[2] as f32).abs() / avg_xz_scale).clamp(0.25, 1000.0),
            value,
            softness: (chunk[4] as f32).clamp(0.0, 1.0),
            square,
            kind,
        });
    }
    out
}

/// Applies ordered [`TerrainSculptCommand`]s (`Displace`, `Smooth`, `Flatten`, `Hole`) directly
/// onto the `(cols x rows)` heightfield grid, scanning only each stamp's local XZ bounding box.
#[allow(clippy::too_many_arguments)]
fn apply_sculpt_commands_to_grid(
    positions: &mut [[f32; 3]],
    hole_cells: &mut Vec<bool>,
    pinned_vertices: &mut Vec<bool>,
    cols: usize,
    rows: usize,
    width: f32,
    depth: f32,
    commands: &[TerrainSculptCommand],
    flatten_zones: &[PreparedFlattenZone],
) {
    if commands.is_empty() || cols < 2 || rows < 2 || positions.len() != cols.saturating_mul(rows) {
        return;
    }
    let segs_x = cols - 1;
    let segs_z = rows - 1;
    let half_w = 0.5 * width;
    let half_d = 0.5 * depth;
    let step_x = width / segs_x as f32;
    let step_z = depth / segs_z as f32;
    let inv_step_x = if step_x > 1e-6 { 1.0 / step_x } else { 0.0 };
    let inv_step_z = if step_z > 1e-6 { 1.0 / step_z } else { 0.0 };
    let mut smooth_scratch: Vec<f32> = Vec::new();

    for cmd in commands {
        if !cmd.x.is_finite()
            || !cmd.z.is_finite()
            || !cmd.radius.is_finite()
            || !cmd.value.is_finite()
            || !cmd.softness.is_finite()
        {
            continue;
        }
        let r = cmd.radius.abs().max(0.25);
        match cmd.kind {
            TerrainSculptKind::Displace => {
                if cmd.value.abs() <= 1e-6 {
                    continue;
                }
                let c_min = (((cmd.x - r + half_w) * inv_step_x).floor() as isize)
                    .clamp(0, segs_x as isize) as usize;
                let c_max = (((cmd.x + r + half_w) * inv_step_x).ceil() as isize)
                    .clamp(0, segs_x as isize) as usize;
                let r_min = (((cmd.z - r + half_d) * inv_step_z).floor() as isize)
                    .clamp(0, segs_z as isize) as usize;
                let r_max = (((cmd.z + r + half_d) * inv_step_z).ceil() as isize)
                    .clamp(0, segs_z as isize) as usize;
                for row in r_min..=r_max {
                    for col in c_min..=c_max {
                        let idx = row * cols + col;
                        let pos = &mut positions[idx];
                        let falloff = sculpt_brush_falloff(
                            (pos[0] - cmd.x).abs(),
                            (pos[2] - cmd.z).abs(),
                            r,
                            cmd.softness,
                            cmd.square,
                        );
                        if falloff > 0.0 {
                            pos[1] += cmd.value * falloff;
                            if falloff >= 0.35 && idx < pinned_vertices.len() {
                                pinned_vertices[idx] = false;
                            }
                        }
                    }
                }
            }
            TerrainSculptKind::Flatten => {
                if pinned_vertices.len() != positions.len() {
                    pinned_vertices.resize(positions.len(), false);
                }
                let c_min = (((cmd.x - r + half_w) * inv_step_x).floor() as isize)
                    .clamp(0, segs_x as isize) as usize;
                let c_max = (((cmd.x + r + half_w) * inv_step_x).ceil() as isize)
                    .clamp(0, segs_x as isize) as usize;
                let r_min = (((cmd.z - r + half_d) * inv_step_z).floor() as isize)
                    .clamp(0, segs_z as isize) as usize;
                let r_max = (((cmd.z + r + half_d) * inv_step_z).ceil() as isize)
                    .clamp(0, segs_z as isize) as usize;
                let target_y = cmd.value;
                for row in r_min..=r_max {
                    for col in c_min..=c_max {
                        let idx = row * cols + col;
                        let pos = &mut positions[idx];
                        let falloff = sculpt_brush_falloff(
                            (pos[0] - cmd.x).abs(),
                            (pos[2] - cmd.z).abs(),
                            r,
                            cmd.softness,
                            cmd.square,
                        );
                        if falloff > 0.0 {
                            let blend = (falloff * 0.92).clamp(0.0, 1.0);
                            pos[1] += (target_y - pos[1]) * blend;
                            if falloff >= 0.35 {
                                pinned_vertices[idx] = true;
                            }
                        }
                    }
                }
            }
            TerrainSculptKind::Smooth => {
                let c_min = (((cmd.x - r + half_w) * inv_step_x).floor() as isize)
                    .clamp(0, segs_x as isize) as usize;
                let c_max = (((cmd.x + r + half_w) * inv_step_x).ceil() as isize)
                    .clamp(0, segs_x as isize) as usize;
                let r_min = (((cmd.z - r + half_d) * inv_step_z).floor() as isize)
                    .clamp(0, segs_z as isize) as usize;
                let r_max = (((cmd.z + r + half_d) * inv_step_z).ceil() as isize)
                    .clamp(0, segs_z as isize) as usize;
                let pad_c_min = c_min.saturating_sub(1);
                let pad_c_max = (c_max + 1).min(cols - 1);
                let pad_r_min = r_min.saturating_sub(1);
                let pad_r_max = (r_max + 1).min(rows - 1);
                let sub_w = pad_c_max - pad_c_min + 1;
                let sub_h = pad_r_max - pad_r_min + 1;
                let strength = cmd.value.abs().clamp(0.05, 1.0);
                let min_step = step_x.min(step_z).max(0.25);
                let radius_cells = (r / min_step).clamp(1.0, 12.0);
                let passes =
                    ((radius_cells * (0.45 + 0.75 * strength)).round() as u32).clamp(2, 10);
                let alpha = (strength * 0.85).clamp(0.20, 0.92);
                smooth_scratch.resize(sub_w * sub_h, 0.0);

                for _ in 0..passes {
                    for sr in 0..sub_h {
                        let gr = pad_r_min + sr;
                        for sc in 0..sub_w {
                            let gc = pad_c_min + sc;
                            smooth_scratch[sr * sub_w + sc] = positions[gr * cols + gc][1];
                        }
                    }
                    for row in r_min..=r_max {
                        let sr = row - pad_r_min;
                        let sr_prev = sr.saturating_sub(1);
                        let sr_next = (sr + 1).min(sub_h - 1);
                        for col in c_min..=c_max {
                            let idx = row * cols + col;
                            let pos = &mut positions[idx];
                            let falloff = sculpt_brush_falloff(
                                (pos[0] - cmd.x).abs(),
                                (pos[2] - cmd.z).abs(),
                                r,
                                cmd.softness,
                                cmd.square,
                            );
                            if falloff <= 1e-4 {
                                continue;
                            }
                            let sc = col - pad_c_min;
                            let sc_prev = sc.saturating_sub(1);
                            let sc_next = (sc + 1).min(sub_w - 1);
                            let avg = (smooth_scratch[sr_prev * sub_w + sc_prev]
                                + 2.0 * smooth_scratch[sr_prev * sub_w + sc]
                                + smooth_scratch[sr_prev * sub_w + sc_next]
                                + 2.0 * smooth_scratch[sr * sub_w + sc_prev]
                                + 4.0 * smooth_scratch[sr * sub_w + sc]
                                + 2.0 * smooth_scratch[sr * sub_w + sc_next]
                                + smooth_scratch[sr_next * sub_w + sc_prev]
                                + 2.0 * smooth_scratch[sr_next * sub_w + sc]
                                + smooth_scratch[sr_next * sub_w + sc_next])
                                * (1.0 / 16.0);
                            let next_y =
                                pos[1] + (avg - pos[1]) * (falloff * alpha).clamp(0.0, 1.0);
                            pos[1] = if flatten_zones.is_empty() {
                                next_y
                            } else {
                                apply_prepared_flatten_zones(pos[0], pos[2], next_y, flatten_zones)
                            };
                            if falloff >= 0.35 && idx < pinned_vertices.len() {
                                pinned_vertices[idx] = false;
                            }
                        }
                    }
                }
            }
            TerrainSculptKind::Hole => {
                let total_cells = segs_x.saturating_mul(segs_z);
                if hole_cells.len() != total_cells {
                    hole_cells.resize(total_cells, false);
                }
                let carve = cmd.value >= 0.0;
                let c_min = (((cmd.x - r + half_w) * inv_step_x).floor() as isize)
                    .clamp(0, (segs_x as isize) - 1) as usize;
                let c_max = (((cmd.x + r + half_w) * inv_step_x).floor() as isize)
                    .clamp(0, (segs_x as isize) - 1) as usize;
                let r_min = (((cmd.z - r + half_d) * inv_step_z).floor() as isize)
                    .clamp(0, (segs_z as isize) - 1) as usize;
                let r_max = (((cmd.z + r + half_d) * inv_step_z).floor() as isize)
                    .clamp(0, (segs_z as isize) - 1) as usize;
                let mut any_marked = false;
                for row in r_min..=r_max {
                    let cz = -half_d + (row as f32 + 0.5) * step_z;
                    let dz = (cz - cmd.z).abs();
                    for col in c_min..=c_max {
                        let cx = -half_w + (col as f32 + 0.5) * step_x;
                        let dx = (cx - cmd.x).abs();
                        let dist = if cmd.square { dx.max(dz) } else { dx.hypot(dz) };
                        if dist <= r {
                            hole_cells[row * segs_x + col] = carve;
                            any_marked = true;
                        }
                    }
                }
                // Guarantee even sub-cell brushes carve/restore the exact quad under the cursor.
                if !any_marked
                    && cmd.x >= -half_w
                    && cmd.x <= half_w
                    && cmd.z >= -half_d
                    && cmd.z <= half_d
                {
                    let cc = (((cmd.x + half_w) * inv_step_x).floor() as isize)
                        .clamp(0, (segs_x as isize) - 1) as usize;
                    let rr = (((cmd.z + half_d) * inv_step_z).floor() as isize)
                        .clamp(0, (segs_z as isize) - 1) as usize;
                    hole_cells[rr * segs_x + cc] = carve;
                }
            }
        }
    }
}

fn parse_terrain_layer_paint_stamps(
    node: &TwinSceneNode,
    world_affine: bevy::math::Affine3A,
) -> Vec<TerrainLayerPaintStamp> {
    let Some(TwinPropValue::FloatList(vals)) = node.extra_props.get("layerPaintStamps") else {
        return Vec::new();
    };
    let (inv_affine, avg_xz_scale, _) = resolve_terrain_inv_affine(world_affine);
    let mut out = Vec::with_capacity(vals.len() / 7);
    for chunk in vals.as_chunks::<7>().0 {
        if !chunk.iter().all(|v| v.is_finite()) {
            continue;
        }
        let (lx, lz) = world_xz_to_local_xz(inv_affine, chunk[0] as f32, chunk[1] as f32);
        if !lx.is_finite() || !lz.is_finite() {
            continue;
        }
        out.push(TerrainLayerPaintStamp {
            x: lx,
            z: lz,
            radius: ((chunk[2] as f32).abs() / avg_xz_scale).clamp(0.25, 1000.0),
            strength: (chunk[3] as f32).clamp(-1.0, 1.0),
            softness: (chunk[4] as f32).clamp(0.0, 1.0),
            square: chunk[5] >= 0.5,
            layer_index: (chunk[6].max(0.0).round() as u32).min(31),
        });
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn apply_thermal_erosion_pass_masked(
    positions: &mut [[f32; 3]],
    cols: usize,
    rows: usize,
    step_x: f32,
    step_z: f32,
    iterations: u32,
    flatten_zones: &[PreparedFlattenZone],
    pinned_vertices: &[bool],
    hole_cells: &[bool],
) {
    if iterations == 0 || cols < 3 || rows < 3 || positions.len() != cols.saturating_mul(rows) {
        return;
    }
    let segs_x = cols - 1;
    let segs_z = rows - 1;
    let has_holes =
        hole_cells.len() == segs_x.saturating_mul(segs_z) && hole_cells.iter().any(|&h| h);
    let mut locked = if pinned_vertices.len() == positions.len() {
        pinned_vertices.to_vec()
    } else {
        vec![false; positions.len()]
    };
    if has_holes {
        for r in 0..segs_z {
            for c in 0..segs_x {
                if hole_cells[r * segs_x + c] {
                    locked[r * cols + c] = true;
                    locked[r * cols + c + 1] = true;
                    locked[(r + 1) * cols + c] = true;
                    locked[(r + 1) * cols + c + 1] = true;
                }
            }
        }
    }
    let has_locked = locked.iter().any(|&v| v);

    let cell = step_x.abs().max(step_z.abs()).max(0.25);
    let talus = cell * 0.65;
    let diag_talus = talus * std::f32::consts::SQRT_2;
    let rate = 0.28_f32;
    let mut delta = vec![0.0_f32; positions.len()];

    for _ in 0..iterations.min(8) {
        delta.fill(0.0);
        for r in 1..(rows - 1) {
            for c in 1..(cols - 1) {
                let idx = r * cols + c;
                if has_locked && locked[idx] {
                    continue;
                }
                let h = positions[idx][1];
                let neighbors: [(usize, f32); 8] = [
                    (idx - 1, talus),
                    (idx + 1, talus),
                    (idx - cols, talus),
                    (idx + cols, talus),
                    (idx - cols - 1, diag_talus),
                    (idx - cols + 1, diag_talus),
                    (idx + cols - 1, diag_talus),
                    (idx + cols + 1, diag_talus),
                ];
                let mut max_excess = 0.0_f32;
                let mut total_excess = 0.0_f32;
                let mut excesses = [0.0_f32; 8];
                for (k, (n_idx, n_talus)) in neighbors.iter().enumerate() {
                    if has_locked && locked[*n_idx] {
                        continue;
                    }
                    let diff = h - positions[*n_idx][1];
                    if diff > *n_talus {
                        let ex = diff - *n_talus;
                        excesses[k] = ex;
                        total_excess += ex;
                        max_excess = max_excess.max(ex);
                    }
                }
                if total_excess <= 1e-5 {
                    continue;
                }
                let transfer = max_excess * 0.5 * rate;
                delta[idx] -= transfer;
                for (k, (n_idx, _)) in neighbors.iter().enumerate() {
                    if excesses[k] > 0.0 {
                        delta[*n_idx] += transfer * (excesses[k] / total_excess);
                    }
                }
            }
        }
        for (idx, pos) in positions.iter_mut().enumerate() {
            if has_locked && locked[idx] {
                continue;
            }
            let d = delta[idx];
            if d.abs() <= 1e-6 {
                continue;
            }
            let next_y = pos[1] + d;
            pos[1] = if flatten_zones.is_empty() {
                next_y
            } else {
                apply_prepared_flatten_zones(pos[0], pos[2], next_y, flatten_zones)
            };
        }
    }
}

/// Deterministic thermal erosion talus-angle relaxation pass over a regular `(cols x rows)`
/// heightfield grid. Preserves exact `flatten_zones` elevations and flat `0.0` datum regions
/// while settling overly steep sculpted or heightmap slopes into realistic natural talus aprons.
pub fn apply_thermal_erosion_pass(
    positions: &mut [[f32; 3]],
    cols: usize,
    rows: usize,
    step_x: f32,
    step_z: f32,
    iterations: u32,
    flatten_zones: &[PreparedFlattenZone],
) {
    apply_thermal_erosion_pass_masked(
        positions,
        cols,
        rows,
        step_x,
        step_z,
        iterations,
        flatten_zones,
        &[],
        &[],
    );
}

#[inline]
pub(crate) fn resolve_square_grid_cols(
    vertex_count: usize,
    subdivisions_hint: u32,
) -> Option<usize> {
    let hinted_cols = (subdivisions_hint.max(1) as usize).saturating_add(1);
    if hinted_cols >= 2 && hinted_cols.saturating_mul(hinted_cols) == vertex_count {
        return Some(hinted_cols);
    }
    let cols = vertex_count.isqrt();
    (cols >= 2 && cols.saturating_mul(cols) == vertex_count).then_some(cols)
}

/// Computes the live world-space [`bevy::math::Affine3A`] of `entity` by walking [`ChildOf`]
/// ancestors' [`Transform`] components (falling back to [`GlobalTransform`] when a node has no
/// [`Transform`]), remaining accurate before `TransformSystems::Propagate` runs and under
/// `MinimalPlugins`.
#[must_use]
pub(crate) fn resolve_live_world_affine(
    entity: Entity,
    transform: Option<&Transform>,
    global_transform: Option<&GlobalTransform>,
    child_of: Option<&ChildOf>,
    ancestors: &Query<(
        Option<&Transform>,
        Option<&GlobalTransform>,
        Option<&ChildOf>,
    )>,
) -> bevy::math::Affine3A {
    let mut acc = match (transform, global_transform) {
        (Some(tf), _) => tf.compute_affine(),
        (None, Some(gt)) => gt.affine(),
        (None, None) => return bevy::math::Affine3A::IDENTITY,
    };
    let mut cur_parent = child_of.map(|c| c.0);
    for _ in 0..32 {
        let Some(parent) = cur_parent else {
            break;
        };
        if parent == entity {
            break;
        }
        let Ok((p_tf, p_gt, p_child_of)) = ancestors.get(parent) else {
            break;
        };
        match (p_tf, p_gt) {
            (Some(tf), _) => {
                acc = tf.compute_affine() * acc;
                cur_parent = p_child_of.map(|c| c.0);
            }
            (None, Some(gt)) => {
                acc = gt.affine() * acc;
                break;
            }
            (None, None) => {
                cur_parent = p_child_of.map(|c| c.0);
            }
        }
    }
    acc
}

/// Transforms all 8 corners of `aabb` by `world_affine` to compute an exact world-space
/// [`NodeWorldBounds`] accounting for ancestor translation, non-uniform scale, and rotation.
#[must_use]
pub(crate) fn compute_world_bounds_from_aabb(
    aabb: &Aabb,
    world_affine: bevy::math::Affine3A,
) -> NodeWorldBounds {
    let c = Vec3::from(aabb.center);
    let h = Vec3::from(aabb.half_extents);
    let mut w_min = Vec3::splat(f32::INFINITY);
    let mut w_max = Vec3::splat(f32::NEG_INFINITY);
    for sx in [-1.0_f32, 1.0] {
        for sy in [-1.0_f32, 1.0] {
            for sz in [-1.0_f32, 1.0] {
                let p = world_affine.transform_point3(Vec3::new(
                    c.x + sx * h.x,
                    c.y + sy * h.y,
                    c.z + sz * h.z,
                ));
                if p.is_finite() {
                    w_min = w_min.min(p);
                    w_max = w_max.max(p);
                }
            }
        }
    }
    if !w_min.is_finite() || !w_max.is_finite() {
        return NodeWorldBounds {
            center: [0.0, 0.0, 0.0],
            size: [1.0, 0.4, 1.0],
        };
    }
    let center = (w_min + w_max) * 0.5;
    let size = w_max - w_min;
    NodeWorldBounds {
        center: [center.x, center.y, center.z],
        size: [size.x.max(1.0), size.y.max(0.4), size.z.max(1.0)],
    }
}

#[inline]
pub(crate) fn hash_affine3a(mut sig: u64, affine: bevy::math::Affine3A) -> u64 {
    for val in affine.to_cols_array() {
        let bits = if val == 0.0 { 0 } else { val.to_bits() };
        sig = sig
            .wrapping_mul(0x9e37_79b1_85eb_ca87)
            .wrapping_add(u64::from(bits));
    }
    sig
}

#[inline]
pub(crate) fn sample_grid_positions_world_height_affine(
    positions: &[[f32; 3]],
    world_affine: bevy::math::Affine3A,
    width: f32,
    depth: f32,
    subdivisions: u32,
    wx: f32,
    wz: f32,
) -> Option<f32> {
    if !wx.is_finite() || !wz.is_finite() {
        return None;
    }
    let cols = resolve_square_grid_cols(positions.len(), subdivisions)?;
    let det = world_affine.matrix3.determinant();
    if !det.is_finite() || det.abs() < 1e-18 {
        return None;
    }
    let inv = world_affine.inverse();
    let ray_origin = inv.transform_point3(Vec3::new(wx, 0.0, wz));
    let ray_dir = inv.transform_vector3(Vec3::Y);
    if !ray_origin.is_finite() || !ray_dir.is_finite() || ray_dir.y.abs() < 1e-6 {
        return None;
    }
    let t = -ray_origin.y / ray_dir.y;
    let lx = ray_origin.x + t * ray_dir.x;
    let lz = ray_origin.z + t * ray_dir.z;

    let w = width.abs().max(1.0);
    let d = depth.abs().max(1.0);
    let u = lx / w + 0.5;
    let v = lz / d + 0.5;
    if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
        return None;
    }

    let segs = cols - 1;
    let gx = (u * segs as f32).clamp(0.0, segs as f32);
    let gz = (v * segs as f32).clamp(0.0, segs as f32);
    let c0 = (gx.floor() as usize).min(segs);
    let r0 = (gz.floor() as usize).min(segs);
    let c1 = (c0 + 1).min(segs);
    let r1 = (r0 + 1).min(segs);
    let fx = gx - c0 as f32;
    let fz = gz - r0 as f32;

    let y00 = positions[r0 * cols + c0][1];
    let y10 = positions[r0 * cols + c1][1];
    let y01 = positions[r1 * cols + c0][1];
    let y11 = positions[r1 * cols + c1][1];
    let y0 = y00 + (y10 - y00) * fx;
    let y1 = y01 + (y11 - y01) * fx;
    let local_y = y0 + (y1 - y0) * fz;
    let world_hit = world_affine.transform_point3(Vec3::new(lx, local_y, lz));
    world_hit.y.is_finite().then_some(world_hit.y)
}

/// Samples the world-space Y elevation of a regular `(subdivisions + 1) x (subdivisions + 1)`
/// terrain [`Mesh`] under an arbitrary world [`bevy::math::Affine3A`] (including parent
/// `TransformGroup` translation, scale, and yaw/tilt rotation) in O(1).
#[must_use]
pub fn sample_grid_mesh_world_height_affine(
    mesh: &Mesh,
    world_affine: bevy::math::Affine3A,
    width: f32,
    depth: f32,
    subdivisions: u32,
    wx: f32,
    wz: f32,
) -> Option<f32> {
    let Some(VertexAttributeValues::Float32x3(positions)) =
        mesh.attribute(Mesh::ATTRIBUTE_POSITION)
    else {
        return None;
    };
    sample_grid_positions_world_height_affine(
        positions,
        world_affine,
        width,
        depth,
        subdivisions,
        wx,
        wz,
    )
}

/// Samples the world-space Y elevation of a regular `(subdivisions + 1) x (subdivisions + 1)`
/// terrain [`Mesh`] in O(1) via direct bilinear grid indexing (also supporting progressive preview grids).
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn sample_grid_mesh_world_height(
    mesh: &Mesh,
    world_translation: Vec3,
    world_scale: Vec3,
    width: f32,
    depth: f32,
    subdivisions: u32,
    wx: f32,
    wz: f32,
) -> Option<f32> {
    if !world_translation.is_finite() {
        return None;
    }
    let sx = if world_scale.x.is_finite() {
        world_scale.x.abs().max(1e-4)
    } else {
        1.0
    };
    let sy = if world_scale.y.is_finite() && world_scale.y.abs() > 1e-4 {
        world_scale.y
    } else {
        1.0
    };
    let sz = if world_scale.z.is_finite() {
        world_scale.z.abs().max(1e-4)
    } else {
        1.0
    };
    let affine = bevy::math::Affine3A::from_scale_rotation_translation(
        Vec3::new(sx, sy, sz),
        Quat::IDENTITY,
        world_translation,
    );
    sample_grid_mesh_world_height_affine(mesh, affine, width, depth, subdivisions, wx, wz)
}

#[inline]
fn compute_grid_curvature_at(
    positions: &[[f32; 3]],
    cols: usize,
    rows: usize,
    step: f32,
    row: usize,
    col: usize,
) -> f32 {
    if cols < 3 || rows < 3 {
        return 0.0;
    }
    let r_prev = row.saturating_sub(1);
    let r_next = (row + 1).min(rows - 1);
    let c_prev = col.saturating_sub(1);
    let c_next = (col + 1).min(cols - 1);
    let h_c = positions[row * cols + col][1];
    let avg = 0.25
        * (positions[r_prev * cols + col][1]
            + positions[r_next * cols + col][1]
            + positions[row * cols + c_prev][1]
            + positions[row * cols + c_next][1]);
    ((h_c - avg) / step.max(0.5)).clamp(-1.0, 1.0)
}

#[derive(Debug, Clone)]
struct TerrainBiomePalette {
    valley_grass: [f32; 3],
    sunlit_grass: [f32; 3],
    upland_grass: [f32; 3],
    earth_scree: [f32; 3],
    layer_colors: Vec<[f32; 3]>,
    layer_visibility: Vec<bool>,
    peak_elevation: f32,
    inv_max_height: f32,
}

impl TerrainBiomePalette {
    fn new(
        peak_elevation: f32,
        max_height: f32,
        custom_layer_tints: Option<([f32; 3], Option<[f32; 3]>)>,
        layer_palette: &[[f32; 3]],
        layer_visibility: &[bool],
    ) -> Self {
        // Bright daylight ShanHaiBi-matched grass & earth defaults (eliminating muddy dark green).
        let default_grass = [0.22_f32, 0.40, 0.12];
        let default_sunlit = [0.34_f32, 0.51, 0.17];
        let default_upland = [0.36_f32, 0.43, 0.18];
        let default_earth = [0.44_f32, 0.38, 0.27];
        let valley_grass = layer_palette
            .first()
            .copied()
            .or_else(|| custom_layer_tints.map(|(p, _)| p))
            .unwrap_or(default_grass);
        let sunlit_grass = if layer_palette.is_empty() && custom_layer_tints.is_none() {
            default_sunlit
        } else {
            [
                (valley_grass[0] * 1.24 + 0.04).min(0.95),
                (valley_grass[1] * 1.20 + 0.04).min(0.95),
                (valley_grass[2] * 1.18 + 0.02).min(0.95),
            ]
        };
        let earth_scree = layer_palette
            .get(1)
            .copied()
            .or_else(|| custom_layer_tints.and_then(|(_, s)| s))
            .unwrap_or(default_earth);
        let upland_grass = custom_layer_tints
            .and_then(|(_, s)| s)
            .unwrap_or(default_upland);

        let mut layer_colors = layer_palette.to_vec();
        if layer_colors.is_empty() {
            layer_colors.push(valley_grass);
            layer_colors.push(earth_scree);
        } else if layer_colors.len() == 1 {
            layer_colors.push(earth_scree);
        }

        Self {
            valley_grass,
            sunlit_grass,
            upland_grass,
            earth_scree,
            layer_colors,
            layer_visibility: layer_visibility.to_vec(),
            peak_elevation: peak_elevation.max(0.0),
            inv_max_height: 1.0 / max_height.max(4.0),
        }
    }

    #[inline]
    fn evaluate(
        &self,
        p: [f32; 3],
        n: [f32; 3],
        curvature: f32,
        paint_stamps: &[TerrainLayerPaintStamp],
    ) -> [f32; 4] {
        let granite_cliff = [0.46_f32, 0.45, 0.43];
        let snow_cap = [0.92_f32, 0.96, 1.0];

        // Multi-scale domain-warped organic patch mask replicating live ShanHaiBi grass + earth clearings.
        let warp_x = p[0] * 0.011 + (terrain_fbm(p[0] * 0.006, p[2] * 0.006, 2, 197) - 0.5) * 1.4;
        let warp_z = p[2] * 0.011
            + (terrain_fbm(p[0] * 0.006 + 7.3, p[2] * 0.006 - 4.1, 2, 223) - 0.5) * 1.4;
        let patch = terrain_fbm(warp_x * 1.8, warp_z * 1.8, 3, 211);
        let micro_clump = terrain_fbm(p[0] * 0.045, p[2] * 0.045, 2, 313);
        let clearing_noise = terrain_ridged(warp_x * 0.95, warp_z * 0.95, 3, 269);

        let elev = (p[1].max(0.0) * self.inv_max_height + (patch - 0.5) * 0.10).clamp(0.0, 1.2);
        let slope = (1.0 - n[1].clamp(0.0, 1.0)).clamp(0.0, 1.0);

        let lush = lerp_linear_rgb(
            self.valley_grass,
            self.sunlit_grass,
            (patch * 0.65 + micro_clump * 0.35).clamp(0.0, 1.0),
        );
        let grass = lerp_linear_rgb(lush, self.upland_grass, (elev * 1.15).clamp(0.0, 1.0));

        // Natural scattered earth/rock patches on flat meadows (matching ShanHaiBi `草地`+`土地` look).
        let natural_earth_patch = (((clearing_noise - 0.66) / 0.16).clamp(0.0, 1.0)
            * ((0.46 - patch) * 2.6).clamp(0.0, 1.0))
        .clamp(0.0, 0.85);
        let meadow = lerp_linear_rgb(grass, self.earth_scree, natural_earth_patch);

        // Slope-driven geological strata: scree -> granite cliff on steep sculpted/mountain slopes.
        let rock_band = lerp_linear_rgb(
            self.earth_scree,
            granite_cliff,
            ((slope - 0.14) * 3.8 + patch * 0.22).clamp(0.0, 1.0),
        );
        let cliff_t = ((slope - 0.10) / 0.16).clamp(0.0, 1.0);
        let excavated_soil_t = if p[1] < -0.75 {
            ((-p[1] - 0.75) / 6.0).clamp(0.0, 0.78)
        } else {
            0.0
        };
        let meadow_or_soil = lerp_linear_rgb(meadow, self.earth_scree, excavated_soil_t);
        let rocky_surface = lerp_linear_rgb(meadow_or_soil, rock_band, cliff_t);

        // Only apply alpine snow caps when the terrain actually has substantial mountain elevation.
        let snow_t = if self.peak_elevation > 15.0 {
            (((elev - 0.56) / 0.24).clamp(0.0, 1.0))
                * (1.0 - ((slope - 0.28) / 0.16).clamp(0.0, 1.0))
        } else {
            0.0
        };
        let mut final_col = lerp_linear_rgb(rocky_surface, snow_cap, snow_t);

        // Interactive multi-layer material splat painting (`草地` / `土地` / custom layers).
        if !paint_stamps.is_empty() {
            for st in paint_stamps {
                if !st.x.is_finite()
                    || !st.z.is_finite()
                    || !st.radius.is_finite()
                    || !st.strength.is_finite()
                {
                    continue;
                }
                let r = st.radius.abs().max(0.25);
                let dx = (p[0] - st.x).abs();
                let dz = (p[2] - st.z).abs();
                if dx >= r || dz >= r {
                    continue;
                }
                let dist = if st.square { dx.max(dz) } else { dx.hypot(dz) };
                if dist >= r {
                    continue;
                }
                let norm_d = (dist / r).clamp(0.0, 1.0);
                let soft = st.softness.clamp(0.05, 1.0);
                let inner = (1.0 - soft).clamp(0.0, 0.95);
                let t = if norm_d <= inner {
                    0.0
                } else {
                    ((norm_d - inner) / (1.0 - inner).max(0.05)).clamp(0.0, 1.0)
                };
                let falloff = (1.0 - t * t * (3.0 - 2.0 * t)) * st.strength.abs().clamp(0.0, 1.0);
                if falloff <= 1e-4 {
                    continue;
                }
                let target_idx = if st.strength < 0.0 {
                    0
                } else {
                    (st.layer_index as usize).min(self.layer_colors.len().saturating_sub(1))
                };
                if st.strength >= 0.0
                    && self.layer_visibility.get(target_idx).copied() == Some(false)
                {
                    continue;
                }
                let target_rgb = self.layer_colors[target_idx];
                // Subtle micro variation so painted splats look organic rather than flat plastic.
                let varied = [
                    (target_rgb[0] * (0.94 + 0.12 * micro_clump)).clamp(0.0, 1.0),
                    (target_rgb[1] * (0.94 + 0.12 * micro_clump)).clamp(0.0, 1.0),
                    (target_rgb[2] * (0.94 + 0.12 * micro_clump)).clamp(0.0, 1.0),
                ];
                final_col = lerp_linear_rgb(final_col, varied, falloff);
            }
        }

        // Subtle curvature cavity shading: bright sunlit ridges (+7%), gentle valley cavity AO (-9%).
        let curv_mod = (1.0 + curvature * 0.08).clamp(0.90, 1.08);
        [
            (final_col[0] * curv_mod).clamp(0.0, 1.0),
            (final_col[1] * curv_mod).clamp(0.0, 1.0),
            (final_col[2] * curv_mod).clamp(0.0, 1.0),
            1.0,
        ]
    }
}

/// Computes an analytical finite-difference normal and MikkTSpace-compatible tangent (`w = 1.0`)
/// at `(row, col)` on a regular `(cols x rows)` heightfield grid in O(1).
#[must_use]
#[inline]
pub fn compute_grid_normal_and_tangent_at(
    positions: &[[f32; 3]],
    cols: usize,
    rows: usize,
    step_x: f32,
    step_z: f32,
    row: usize,
    col: usize,
) -> ([f32; 3], [f32; 4]) {
    if cols == 0
        || rows == 0
        || row >= rows
        || col >= cols
        || positions.len() != cols.saturating_mul(rows)
    {
        return ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0, 1.0]);
    }
    let sx = if step_x.is_finite() && step_x > 1e-5 {
        step_x
    } else {
        1.0
    };
    let sz = if step_z.is_finite() && step_z > 1e-5 {
        step_z
    } else {
        1.0
    };

    let dy_dx = if cols <= 1 {
        0.0
    } else if col == 0 {
        (positions[row * cols + 1][1] - positions[row * cols][1]) / sx
    } else if col + 1 == cols {
        (positions[row * cols + col][1] - positions[row * cols + col - 1][1]) / sx
    } else {
        (positions[row * cols + col + 1][1] - positions[row * cols + col - 1][1]) / (2.0 * sx)
    };

    let dy_dz = if rows <= 1 {
        0.0
    } else if row == 0 {
        (positions[cols + col][1] - positions[col][1]) / sz
    } else if row + 1 == rows {
        (positions[row * cols + col][1] - positions[(row - 1) * cols + col][1]) / sz
    } else {
        (positions[(row + 1) * cols + col][1] - positions[(row - 1) * cols + col][1]) / (2.0 * sz)
    };

    if !dy_dx.is_finite() || !dy_dz.is_finite() {
        return ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0, 1.0]);
    }

    // Promote to f64 during normalization so extreme finite f32 slopes (|dy_dx| > 1e19)
    // never overflow `dy_dx * dy_dx` to +inf and collapse normals/tangents to zero vectors.
    let gx = f64::from(dy_dx);
    let gz = f64::from(dy_dz);
    let inv_n = 1.0 / (gx * gx + 1.0 + gz * gz).sqrt();
    let normal = [(-gx * inv_n) as f32, inv_n as f32, (-gz * inv_n) as f32];
    // `dP/du = (1, dy_dx, 0)` is analytically orthogonal to `N = (-dy_dx, 1, -dy_dz) * inv_n`,
    // and Bevy's MikkTSpace (`generate_tangents`) encodes `w = +1.0` for this grid UV layout.
    let inv_t = 1.0 / (1.0 + gx * gx).sqrt();
    let tangent = [inv_t as f32, (gx * inv_t) as f32, 0.0, 1.0];
    (normal, tangent)
}

/// Computes all vertex normals and MikkTSpace-compatible tangents for a regular `(cols x rows)`
/// heightfield grid in a single cache-friendly O(N) pass without triangle adjacency welding.
#[must_use]
pub fn compute_grid_normals_and_tangents(
    positions: &[[f32; 3]],
    cols: usize,
    rows: usize,
    width: f32,
    depth: f32,
) -> (Vec<[f32; 3]>, Vec<[f32; 4]>) {
    let total = positions.len();
    if cols == 0 || rows == 0 || total != cols.saturating_mul(rows) {
        return (
            vec![[0.0, 1.0, 0.0]; total],
            vec![[1.0, 0.0, 0.0, 1.0]; total],
        );
    }
    let step_x = width.abs().max(1e-3) / (cols.saturating_sub(1).max(1) as f32);
    let step_z = depth.abs().max(1e-3) / (rows.saturating_sub(1).max(1) as f32);
    let mut normals = Vec::with_capacity(total);
    let mut tangents = Vec::with_capacity(total);
    for r in 0..rows {
        for c in 0..cols {
            let (n, t) =
                compute_grid_normal_and_tangent_at(positions, cols, rows, step_x, step_z, r, c);
            normals.push(n);
            tangents.push(t);
        }
    }
    (normals, tangents)
}

/// Pre-classified regional GIS DEM preset morphology (eliminating per-vertex string allocations).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GisRegionalPresetKind {
    /// Default multi-harmonic ridge morphology.
    #[default]
    Generic,
    /// West Lake basin surrounded by west/south hills and eastern alluvial plain.
    Hangzhou,
    /// Flat Weihe central basin with steep southern Qinling mountain range.
    Xian,
    /// Coastal western mountain ridges sloping into eastern bay (`u > 0.64`).
    Ninghai,
}

fn contains_ascii_case_insensitive(haystack: &str, needle_lower: &[u8]) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    let bytes = haystack.as_bytes();
    if bytes.len() < needle_lower.len() {
        return false;
    }
    bytes
        .windows(needle_lower.len())
        .any(|win| win.eq_ignore_ascii_case(needle_lower))
}

impl GisRegionalPresetKind {
    /// Classifies an optional preset identifier without allocating temporary strings.
    #[must_use]
    pub fn from_preset_id(preset_id: Option<&str>) -> Self {
        let Some(raw) = preset_id else {
            return Self::Generic;
        };
        if contains_ascii_case_insensitive(raw, b"hangzhou") {
            Self::Hangzhou
        } else if contains_ascii_case_insensitive(raw, b"xian") {
            Self::Xian
        } else if contains_ascii_case_insensitive(raw, b"ninghai") {
            Self::Ninghai
        } else {
            Self::Generic
        }
    }
}

/// Evaluates zero-allocation procedural GIS DEM height for `provider` and regional `preset`.
#[must_use]
pub fn evaluate_gis_regional_relief_height(
    x: f32,
    z: f32,
    width: f32,
    depth: f32,
    height_scale: f32,
    provider: TwinGisTerrainProvider,
    preset: GisRegionalPresetKind,
) -> f32 {
    let nx = x / width.max(1.0);
    let nz = z / depth.max(1.0);
    let amp = match provider {
        TwinGisTerrainProvider::CesiumTerrain => height_scale * 0.22,
        TwinGisTerrainProvider::ArcGisTerrain => height_scale * 0.18,
        TwinGisTerrainProvider::Preset => height_scale * 0.15,
    };
    let edge =
        (1.0 - (nx * 2.0).powi(4)).clamp(0.0, 1.0) * (1.0 - (nz * 2.0).powi(4)).clamp(0.0, 1.0);
    match preset {
        GisRegionalPresetKind::Hangzhou => {
            let u = nx + 0.5;
            let v = nz + 0.5;
            let lake_basin = 1.0 - (-((u - 0.34).powi(2) + (v - 0.52).powi(2)) * 28.0).exp();
            let west_hills = (1.0 - u).clamp(0.0, 1.0).powf(1.3)
                * (0.55 + 0.45 * ((nx * 9.0).sin() * (nz * 8.0).cos()));
            (west_hills * lake_basin * height_scale * 0.34 * edge).max(0.0)
        }
        GisRegionalPresetKind::Xian => {
            let v = nz + 0.5;
            let qinling = ((v - 0.58) * 2.4).clamp(0.0, 1.0).powf(1.5);
            let detail = 0.65 + 0.35 * ((nx * 11.0).sin() * (nz * 7.0).cos());
            ((qinling * detail * 0.45 + 0.03 * (nx * 5.0).cos().abs()) * height_scale * edge)
                .max(0.0)
        }
        GisRegionalPresetKind::Ninghai => {
            let u = nx + 0.5;
            let v = nz + 0.5;
            let coast = 0.64 + 0.09 * (v * 5.4).sin();
            if u >= coast {
                return 0.0;
            }
            let inland = ((coast - u) / coast.max(0.1)).clamp(0.0, 1.0).powf(0.85);
            let ridge = 0.6 + 0.4 * ((nx * 10.5).sin() * (nz * 9.2).cos());
            (inland * ridge * height_scale * 0.32 * edge).max(0.0)
        }
        GisRegionalPresetKind::Generic => {
            let ridge = (nx * 4.2).sin() * (nz * 3.7).cos() * 0.55
                + ((nx + nz) * 7.5).sin() * 0.25
                + ((nx * 2.1 - nz * 3.3) * 5.0).cos() * 0.20;
            ((ridge * 0.5 + 0.5) * amp * edge).max(0.0)
        }
    }
}

/// Relief synthesis domain for [`TerrainMeshBuildSpec`].
#[derive(Debug, Clone)]
pub enum TerrainReliefKind {
    /// `TwinNodeKind::Terrain` procedural/sculptable relief with sculpt stamps, material-layer
    /// paint stamps, thermal erosion relaxation, `UV_1`, and vertex biome colors.
    ProceduralTerrain {
        /// When `true`, base heightfield without a heightmap starts at flat `y = 0.0` (1:1 ShanHaiBi default).
        flat_datum: bool,
        /// Procedural alpine mountain relief seed (`0` = canonical default alpine range).
        terrain_seed: u32,
        /// Interactive terrain sculpt elevation stamps (`地形雕塑`).
        sculpt_stamps: Vec<TerrainSculptStamp>,
        /// Ordered terrain sculpt commands (`Displace`, `Smooth`, `Flatten`, `Hole`).
        sculpt_commands: Vec<TerrainSculptCommand>,
        /// Interactive material-layer paint stamps (`草地`/`土地`/custom layers).
        layer_paint_stamps: Vec<TerrainLayerPaintStamp>,
        /// Linear RGB palette for all child `terrain-material-layer` nodes.
        layer_palette: Vec<[f32; 3]>,
        /// Visibility flags aligned with `layer_palette` so hidden layers never shift indices.
        layer_visibility: Vec<bool>,
        /// Optional primary/secondary biome RGB overrides.
        custom_layer_tints: Option<([f32; 3], Option<[f32; 3]>)>,
        /// Thermal-erosion talus relaxation passes applied to sculpted/heightmap surfaces.
        thermal_erosion_iters: u32,
    },
    /// `TwinNodeKind::GisTerrain` regional ENU heightfield without vertex color tinting.
    GisRegional {
        /// GIS terrain provider kind.
        provider: TwinGisTerrainProvider,
        /// Pre-classified regional preset morphology.
        preset: GisRegionalPresetKind,
    },
}

/// Self-contained specification for building a `Terrain` or `GisTerrain` heightfield [`Mesh`]
/// either synchronously, incrementally across `wasm32` frames, or on a native background thread.
#[derive(Debug, Clone)]
pub struct TerrainMeshBuildSpec {
    /// Clamped X span in meters.
    pub width: f32,
    /// Clamped Z span in meters.
    pub depth: f32,
    /// Clamped grid subdivisions per axis.
    pub subdivisions: u32,
    /// Finite height multiplier in meters.
    pub height_scale: f32,
    /// Optional thread-safe heightmap pixel snapshot.
    pub heightmap: Option<TerrainHeightmapSnapshot>,
    /// Pre-validated polygon flatten zones with padded XZ bounding boxes.
    pub flatten_zones: Vec<PreparedFlattenZone>,
    /// Domain-specific relief mode (`ProceduralTerrain` vs `GisRegional`).
    pub relief: TerrainReliefKind,
}

impl TerrainMeshBuildSpec {
    /// Creates a sanitized specification for `TwinNodeKind::Terrain`.
    #[must_use]
    #[allow(clippy::too_many_arguments)]
    pub fn new_procedural_terrain(
        width: f32,
        height: f32,
        subdivisions: u32,
        height_scale: f32,
        heightmap: Option<TerrainHeightmapSnapshot>,
        flatten_zones: &[TwinTerrainFlattenZone],
        sculpt_stamps: &[TerrainSculptStamp],
        custom_layer_tints: Option<([f32; 3], Option<[f32; 3]>)>,
    ) -> Self {
        let w = if width.is_finite() {
            width.abs().clamp(1.0, 10_000.0)
        } else {
            100.0
        };
        let d = if height.is_finite() {
            height.abs().clamp(1.0, 10_000.0)
        } else {
            100.0
        };
        let safe_scale = if height_scale.is_finite() {
            height_scale.clamp(-10_000.0, 10_000.0)
        } else {
            100.0
        };
        Self {
            width: w,
            depth: d,
            subdivisions: subdivisions.clamp(1, 256),
            height_scale: safe_scale,
            heightmap,
            flatten_zones: PreparedFlattenZone::prepare_list(flatten_zones),
            relief: TerrainReliefKind::ProceduralTerrain {
                flat_datum: false,
                terrain_seed: 0,
                sculpt_stamps: sculpt_stamps.to_vec(),
                sculpt_commands: Vec::new(),
                layer_paint_stamps: Vec::new(),
                layer_palette: Vec::new(),
                layer_visibility: Vec::new(),
                custom_layer_tints,
                thermal_erosion_iters: 0,
            },
        }
    }

    /// Configures flat-datum initial relief (`y = 0.0` when no heightmap/JSON is loaded).
    #[must_use]
    pub fn with_flat_datum(mut self, flat_datum: bool) -> Self {
        if let TerrainReliefKind::ProceduralTerrain {
            flat_datum: ref mut fd,
            ..
        } = self.relief
        {
            *fd = flat_datum;
        }
        self
    }

    /// Configures the deterministic procedural mountain relief seed (`0` = canonical default).
    #[must_use]
    pub fn with_terrain_seed(mut self, seed: u32) -> Self {
        if let TerrainReliefKind::ProceduralTerrain {
            terrain_seed: ref mut ts,
            ..
        } = self.relief
        {
            *ts = seed;
        }
        self
    }

    /// Attaches ordered sculpt commands (`Displace`, `Smooth`, `Flatten`, `Hole`).
    #[must_use]
    pub fn with_sculpt_commands(mut self, commands: Vec<TerrainSculptCommand>) -> Self {
        if let TerrainReliefKind::ProceduralTerrain {
            sculpt_commands, ..
        } = &mut self.relief
        {
            *sculpt_commands = commands;
        }
        self
    }

    /// Attaches interactive material-layer splat paint stamps (`草地`/`土地`/custom layers).
    #[must_use]
    pub fn with_layer_paint_stamps(mut self, stamps: Vec<TerrainLayerPaintStamp>) -> Self {
        if let TerrainReliefKind::ProceduralTerrain {
            layer_paint_stamps, ..
        } = &mut self.relief
        {
            *layer_paint_stamps = stamps;
        }
        self
    }

    /// Attaches resolved linear RGB tints for child `terrain-material-layer` nodes.
    #[must_use]
    pub fn with_layer_palette(mut self, palette: Vec<[f32; 3]>) -> Self {
        if let TerrainReliefKind::ProceduralTerrain { layer_palette, .. } = &mut self.relief {
            *layer_palette = palette;
        }
        self
    }

    /// Attaches visibility flags aligned with `layer_palette` so hidden layers never shift indices.
    #[must_use]
    pub fn with_layer_visibility(mut self, visibility: Vec<bool>) -> Self {
        if let TerrainReliefKind::ProceduralTerrain {
            layer_visibility, ..
        } = &mut self.relief
        {
            *layer_visibility = visibility;
        }
        self
    }

    /// Configures deterministic post-heightfield thermal erosion talus relaxation passes.
    #[must_use]
    pub fn with_thermal_erosion(mut self, iterations: u32) -> Self {
        if let TerrainReliefKind::ProceduralTerrain {
            thermal_erosion_iters,
            ..
        } = &mut self.relief
        {
            *thermal_erosion_iters = iterations.min(8);
        }
        self
    }

    /// Creates a sanitized specification for `TwinNodeKind::GisTerrain`.
    #[must_use]
    #[allow(clippy::too_many_arguments)]
    pub fn new_gis_terrain(
        width: f32,
        depth: f32,
        subdivisions: u32,
        max_subdivisions: u32,
        height_scale: f32,
        heightmap: Option<TerrainHeightmapSnapshot>,
        provider: TwinGisTerrainProvider,
        preset_id: Option<&str>,
        flatten_zones: &[TwinTerrainFlattenZone],
    ) -> Self {
        let w = if width.is_finite() {
            width.abs().clamp(2.0, 20_000.0)
        } else {
            200.0
        };
        let d = if depth.is_finite() {
            depth.abs().clamp(2.0, 20_000.0)
        } else {
            200.0
        };
        let safe_scale = if height_scale.is_finite() {
            height_scale.clamp(0.0, 4_000.0)
        } else {
            16.0
        };
        Self {
            width: w,
            depth: d,
            subdivisions: subdivisions.clamp(2, max_subdivisions.max(2)),
            height_scale: safe_scale,
            heightmap,
            flatten_zones: PreparedFlattenZone::prepare_list(flatten_zones),
            relief: TerrainReliefKind::GisRegional {
                provider,
                preset: GisRegionalPresetKind::from_preset_id(preset_id),
            },
        }
    }
}

/// Completed terrain [`Mesh`] paired with its exact local [`Aabb`] and build metadata.
#[derive(Debug)]
pub struct BuiltTerrainMesh {
    /// Synthesized triangle-list heightfield mesh.
    pub mesh: Mesh,
    /// Exact local-space bounding box computed in O(1) during vertex height synthesis.
    pub aabb: Aabb,
    /// Local terrain X span in meters.
    pub width: f32,
    /// Local terrain Z span in meters.
    pub depth: f32,
    /// Subdivisions per axis baked into `mesh`.
    pub subdivisions: u32,
    /// `true` if `mesh` was displaced using a decoded heightmap snapshot.
    pub used_heightmap: bool,
    /// Optional row-major quad hole mask (`subdivisions * subdivisions`); empty when no holes exist.
    pub hole_cells: Vec<bool>,
}

#[derive(Debug, Clone, Copy)]
struct SculptBoundsXz {
    min_x: f32,
    max_x: f32,
    min_z: f32,
    max_z: f32,
}

impl SculptBoundsXz {
    fn from_stamps(stamps: &[TerrainSculptStamp]) -> Option<Self> {
        let mut min_x = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut min_z = f32::INFINITY;
        let mut max_z = f32::NEG_INFINITY;
        let mut any_valid = false;
        for st in stamps {
            if !st.x.is_finite()
                || !st.z.is_finite()
                || !st.radius.is_finite()
                || !st.delta_y.is_finite()
                || !st.softness.is_finite()
            {
                continue;
            }
            let r = st.radius.abs().max(0.25);
            min_x = min_x.min(st.x - r);
            max_x = max_x.max(st.x + r);
            min_z = min_z.min(st.z - r);
            max_z = max_z.max(st.z + r);
            any_valid = true;
        }
        any_valid.then_some(Self {
            min_x,
            max_x,
            min_z,
            max_z,
        })
    }

    #[inline]
    fn contains(self, x: f32, z: f32) -> bool {
        x >= self.min_x && x <= self.max_x && z >= self.min_z && z <= self.max_z
    }
}

/// Incremental two-phase terrain grid mesh builder supporting both budgeted frame-sliced stepping
/// (`wasm32`) and full/cancellable background worker execution (`not(target_arch = "wasm32")`).
#[derive(Debug)]
pub struct TerrainMeshBuildStepper {
    spec: TerrainMeshBuildSpec,
    segs: usize,
    cols: usize,
    rows: usize,
    sculpt_bounds: Option<SculptBoundsXz>,
    height_row: usize,
    shade_row: usize,
    min_y: f32,
    max_y: f32,
    peak_y: f32,
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    tangents: Vec<[f32; 4]>,
    uv0: Vec<[f32; 2]>,
    uv1: Option<Vec<[f32; 2]>>,
    colors: Option<Vec<[f32; 4]>>,
    hole_cells: Vec<bool>,
}

impl TerrainMeshBuildStepper {
    /// Initializes an incremental synthesis stepper for `spec` with lazy per-phase vertex buffer
    /// allocation so spawning tasks never spikes multi-megabyte main-thread allocations upfront.
    #[must_use]
    pub fn new(spec: TerrainMeshBuildSpec) -> Self {
        let segs = spec.subdivisions.max(1) as usize;
        let cols = segs + 1;
        let rows = segs + 1;
        let is_procedural = matches!(spec.relief, TerrainReliefKind::ProceduralTerrain { .. });
        let sculpt_bounds = match &spec.relief {
            TerrainReliefKind::ProceduralTerrain { sculpt_stamps, .. } => {
                SculptBoundsXz::from_stamps(sculpt_stamps)
            }
            TerrainReliefKind::GisRegional { .. } => None,
        };
        Self {
            spec,
            segs,
            cols,
            rows,
            sculpt_bounds,
            height_row: 0,
            shade_row: 0,
            min_y: f32::INFINITY,
            max_y: f32::NEG_INFINITY,
            peak_y: 1.0,
            positions: Vec::new(),
            normals: Vec::new(),
            tangents: Vec::new(),
            uv0: Vec::new(),
            uv1: is_procedural.then(Vec::new),
            colors: is_procedural.then(Vec::new),
            hole_cells: Vec::new(),
        }
    }

    /// Returns normalized synthesis progress in `0.0..=1.0`.
    #[must_use]
    pub fn progress(&self) -> f32 {
        let total_rows = (self.rows * 2).max(1);
        ((self.height_row + self.shade_row) as f32 / total_rows as f32).clamp(0.0, 1.0)
    }

    /// Returns `true` once all vertex height, normal, tangent, and biome-color rows are synthesized.
    #[must_use]
    pub const fn is_finished(&self) -> bool {
        self.height_row >= self.rows && self.shade_row >= self.rows
    }

    fn step_height_rows(&mut self, max_rows: usize) -> usize {
        let end_row = (self.height_row + max_rows).min(self.rows);
        let processed = end_row.saturating_sub(self.height_row);
        if processed == 0 {
            return 0;
        }
        if self.positions.capacity() == 0 {
            let total = self.cols * self.rows;
            self.positions.reserve_exact(total);
            self.uv0.reserve_exact(total);
            if let Some(uv1) = self.uv1.as_mut() {
                uv1.reserve_exact(total);
            }
        }
        let inv_segs = 1.0 / (self.segs as f32);
        let w = self.spec.width;
        let d = self.spec.depth;
        let scale = self.spec.height_scale;

        for r in self.height_row..end_row {
            let v = r as f32 * inv_segs;
            let z = (v - 0.5) * d;
            for c in 0..self.cols {
                let u = c as f32 * inv_segs;
                let x = (u - 0.5) * w;
                let raw_y = if let Some(hm) = self.spec.heightmap.as_ref() {
                    let norm_h = match &self.spec.relief {
                        TerrainReliefKind::ProceduralTerrain { .. } => {
                            hm.sample_bicubic_normalized(u, v)
                        }
                        TerrainReliefKind::GisRegional { .. } => hm.sample_normalized(u, v),
                    };
                    norm_h * scale
                } else {
                    match &self.spec.relief {
                        TerrainReliefKind::ProceduralTerrain {
                            flat_datum,
                            terrain_seed,
                            ..
                        } => {
                            if *flat_datum {
                                0.0
                            } else {
                                evaluate_alpine_relief_with_seed(x, z, w, d, scale, *terrain_seed)
                            }
                        }
                        TerrainReliefKind::GisRegional { provider, preset } => {
                            evaluate_gis_regional_relief_height(
                                x, z, w, d, scale, *provider, *preset,
                            )
                        }
                    }
                };
                let flat_y = apply_prepared_flatten_zones(x, z, raw_y, &self.spec.flatten_zones);
                let y = match (&self.spec.relief, self.sculpt_bounds) {
                    (TerrainReliefKind::ProceduralTerrain { sculpt_stamps, .. }, Some(bounds))
                        if bounds.contains(x, z) =>
                    {
                        apply_sculpt_stamps(x, z, flat_y, sculpt_stamps)
                    }
                    _ => flat_y,
                };
                self.min_y = self.min_y.min(y);
                self.max_y = self.max_y.max(y);
                self.peak_y = self.peak_y.max(y.abs());
                self.positions.push([x, y, z]);
                self.uv0.push([u, v]);
                if let Some(uv1) = self.uv1.as_mut() {
                    uv1.push([x * 0.05, z * 0.05]);
                }
            }
        }
        self.height_row = end_row;
        if self.height_row >= self.rows
            && let TerrainReliefKind::ProceduralTerrain {
                sculpt_commands,
                thermal_erosion_iters,
                ..
            } = &self.spec.relief
        {
            let mut pinned_vertices: Vec<bool> = Vec::new();
            if !sculpt_commands.is_empty() {
                apply_sculpt_commands_to_grid(
                    &mut self.positions,
                    &mut self.hole_cells,
                    &mut pinned_vertices,
                    self.cols,
                    self.rows,
                    self.spec.width,
                    self.spec.depth,
                    sculpt_commands,
                    &self.spec.flatten_zones,
                );
                self.min_y = f32::INFINITY;
                self.max_y = f32::NEG_INFINITY;
                self.peak_y = 1.0;
                for pos in &self.positions {
                    self.min_y = self.min_y.min(pos[1]);
                    self.max_y = self.max_y.max(pos[1]);
                    self.peak_y = self.peak_y.max(pos[1].abs());
                }
            }
            if *thermal_erosion_iters > 0 && (self.max_y - self.min_y) > 0.25 {
                let step_x = self.spec.width / (self.segs as f32);
                let step_z = self.spec.depth / (self.segs as f32);
                apply_thermal_erosion_pass_masked(
                    &mut self.positions,
                    self.cols,
                    self.rows,
                    step_x,
                    step_z,
                    *thermal_erosion_iters,
                    &self.spec.flatten_zones,
                    &pinned_vertices,
                    &self.hole_cells,
                );
                self.min_y = f32::INFINITY;
                self.max_y = f32::NEG_INFINITY;
                self.peak_y = 1.0;
                for pos in &self.positions {
                    self.min_y = self.min_y.min(pos[1]);
                    self.max_y = self.max_y.max(pos[1]);
                    self.peak_y = self.peak_y.max(pos[1].abs());
                }
            }
        }
        processed
    }

    fn step_shade_rows(&mut self, max_rows: usize) -> usize {
        if self.height_row < self.rows {
            return 0;
        }
        let end_row = (self.shade_row + max_rows).min(self.rows);
        let processed = end_row.saturating_sub(self.shade_row);
        if processed == 0 {
            return 0;
        }
        if self.normals.capacity() == 0 {
            let total = self.cols * self.rows;
            self.normals.reserve_exact(total);
            self.tangents.reserve_exact(total);
            if let Some(colors) = self.colors.as_mut() {
                colors.reserve_exact(total);
            }
        }
        let step_x = self.spec.width / (self.segs as f32);
        let step_z = self.spec.depth / (self.segs as f32);
        let avg_step = 0.5 * (step_x + step_z);
        let (palette, paint_stamps): (Option<TerrainBiomePalette>, &[TerrainLayerPaintStamp]) =
            match &self.spec.relief {
                TerrainReliefKind::ProceduralTerrain {
                    custom_layer_tints,
                    layer_palette,
                    layer_visibility,
                    layer_paint_stamps,
                    ..
                } => (
                    Some(TerrainBiomePalette::new(
                        self.max_y.max(0.0),
                        self.peak_y.max(self.spec.height_scale.abs()),
                        *custom_layer_tints,
                        layer_palette,
                        layer_visibility,
                    )),
                    layer_paint_stamps.as_slice(),
                ),
                TerrainReliefKind::GisRegional { .. } => (None, &[]),
            };

        for r in self.shade_row..end_row {
            for c in 0..self.cols {
                let idx = r * self.cols + c;
                let (n, t) = compute_grid_normal_and_tangent_at(
                    &self.positions,
                    self.cols,
                    self.rows,
                    step_x,
                    step_z,
                    r,
                    c,
                );
                self.normals.push(n);
                self.tangents.push(t);
                if let (Some(pal), Some(colors)) = (palette.as_ref(), self.colors.as_mut()) {
                    let curv = compute_grid_curvature_at(
                        &self.positions,
                        self.cols,
                        self.rows,
                        avg_step,
                        r,
                        c,
                    );
                    colors.push(pal.evaluate(self.positions[idx], n, curv, paint_stamps));
                }
            }
        }
        self.shade_row = end_row;
        processed
    }

    /// Advances heightfield and normal/tangent/biome rows within `vertex_budget`, returning
    /// `(vertex_operations_performed, is_finished)`.
    pub fn step_vertices_counted(&mut self, vertex_budget: usize) -> (usize, bool) {
        if self.is_finished() || vertex_budget == 0 {
            return (0, self.is_finished());
        }
        let mut remaining_rows = (vertex_budget / self.cols.max(1)).max(1);
        let mut rows_done = 0_usize;
        if self.height_row < self.rows {
            let used = self.step_height_rows(remaining_rows);
            rows_done += used;
            remaining_rows = remaining_rows.saturating_sub(used);
        }
        if remaining_rows > 0 && self.height_row >= self.rows && self.shade_row < self.rows {
            let used = self.step_shade_rows(remaining_rows);
            rows_done += used;
        }
        (rows_done.saturating_mul(self.cols), self.is_finished())
    }

    /// Advances heightfield and normal/tangent/biome rows within `vertex_budget`, returning `true` when finished.
    pub fn step_vertices(&mut self, vertex_budget: usize) -> bool {
        self.step_vertices_counted(vertex_budget.max(1)).1
    }

    /// Finalizes triangle indices and assembles the completed [`BuiltTerrainMesh`].
    #[must_use]
    pub fn into_built_mesh(mut self) -> BuiltTerrainMesh {
        if !self.is_finished() {
            let _ = self.step_height_rows(self.rows);
            let _ = self.step_shade_rows(self.rows);
        }

        let has_holes = self.hole_cells.len() == self.segs.saturating_mul(self.segs)
            && self.hole_cells.iter().any(|&h| h);
        let mut indices = Vec::with_capacity(self.segs * self.segs * 6);
        for r in 0..self.segs {
            let row_base = (r * self.cols) as u32;
            let next_base = ((r + 1) * self.cols) as u32;
            let cell_row = r * self.segs;
            for c in 0..(self.segs as u32) {
                if has_holes && self.hole_cells[cell_row + c as usize] {
                    continue;
                }
                let i0 = row_base + c;
                let i1 = i0 + 1;
                let i2 = next_base + c;
                let i3 = i2 + 1;
                indices.extend_from_slice(&[i0, i2, i1, i1, i2, i3]);
            }
        }
        if indices.is_empty() && !self.positions.is_empty() {
            // Keep index buffer non-empty for WebGL2/WebGPU backends when every quad is hollowed.
            indices.extend_from_slice(&[0, 0, 0]);
        }

        let mut mesh = Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        );
        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, self.positions);
        mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, self.normals);
        mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, self.uv0);
        if let Some(uv1) = self.uv1 {
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_1, uv1);
        }
        if let Some(colors) = self.colors {
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
        }
        mesh.insert_attribute(Mesh::ATTRIBUTE_TANGENT, self.tangents);
        mesh.insert_indices(Indices::U32(indices));

        let min_y = if self.min_y.is_finite() {
            self.min_y
        } else {
            0.0
        };
        let max_y = if self.max_y.is_finite() {
            self.max_y.max(min_y)
        } else {
            0.0
        };
        let min_pt = Vec3::new(-0.5 * self.spec.width, min_y, -0.5 * self.spec.depth);
        let max_pt = Vec3::new(0.5 * self.spec.width, max_y, 0.5 * self.spec.depth);
        let aabb = Aabb::from_min_max(min_pt, max_pt);

        BuiltTerrainMesh {
            mesh,
            aabb,
            width: self.spec.width,
            depth: self.spec.depth,
            subdivisions: self.spec.subdivisions,
            used_heightmap: self.spec.heightmap.is_some(),
            hole_cells: if has_holes {
                self.hole_cells
            } else {
                Vec::new()
            },
        }
    }

    /// Runs all synthesis phases synchronously to completion.
    #[must_use]
    pub fn build_blocking(mut self) -> BuiltTerrainMesh {
        let _ = self.step_height_rows(self.rows);
        let _ = self.step_shade_rows(self.rows);
        self.into_built_mesh()
    }
}

/// Target upgrade stage of an active [`TerrainAsyncBuildTask`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerrainBuildStage {
    /// Full-resolution procedural fallback relief (upgrading Frame-0 coarse preview).
    ProceduralHighRes,
    /// Full-resolution heightmap-displaced relief.
    HeightmapDisplaced,
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Debug)]
struct SharedTerrainJobState {
    cancelled: AtomicBool,
    finished: AtomicBool,
    completed_rows: AtomicUsize,
    total_rows: usize,
    result: Mutex<Option<BuiltTerrainMesh>>,
}

#[cfg(not(target_arch = "wasm32"))]
type TerrainWorkerJob = Box<dyn FnOnce() + Send + 'static>;

#[cfg(not(target_arch = "wasm32"))]
struct TerrainWorkerQueue {
    jobs: Mutex<VecDeque<TerrainWorkerJob>>,
    cv: Condvar,
}

#[cfg(not(target_arch = "wasm32"))]
struct TerrainWorkerPool {
    queue: Arc<TerrainWorkerQueue>,
    worker_count: usize,
}

#[cfg(not(target_arch = "wasm32"))]
impl TerrainWorkerPool {
    fn global() -> &'static Self {
        static POOL: OnceLock<TerrainWorkerPool> = OnceLock::new();
        POOL.get_or_init(|| {
            let desired = std::thread::available_parallelism().map_or(2, |n| n.get().clamp(1, 4));
            let queue = Arc::new(TerrainWorkerQueue {
                jobs: Mutex::new(VecDeque::new()),
                cv: Condvar::new(),
            });
            let mut spawned = 0_usize;
            for idx in 0..desired {
                let q = Arc::clone(&queue);
                let builder = std::thread::Builder::new().name(format!("dt-terrain-{idx}"));
                if builder
                    .spawn(move || {
                        loop {
                            let job = {
                                let mut guard = q.jobs.lock();
                                while guard.is_empty() {
                                    q.cv.wait(&mut guard);
                                }
                                guard.pop_front()
                            };
                            if let Some(task) = job {
                                task();
                            }
                        }
                    })
                    .is_ok()
                {
                    spawned += 1;
                }
            }
            Self {
                queue,
                worker_count: spawned,
            }
        })
    }

    fn submit(&self, job: TerrainWorkerJob) {
        self.queue.jobs.lock().push_back(job);
        self.queue.cv.notify_one();
    }
}

#[derive(Debug)]
enum TerrainTaskBackend {
    FrameSliced {
        stepper: Option<Box<TerrainMeshBuildStepper>>,
        vertex_budget: usize,
    },
    #[cfg(not(target_arch = "wasm32"))]
    BackgroundThread { state: Arc<SharedTerrainJobState> },
}

/// Active non-blocking terrain mesh build task attached to `Terrain` or `GisTerrain` entities.
///
/// - On `wasm32` (or when [`TerrainAsyncMode::FrameSliced`] is configured), steps rows incrementally
///   within a per-frame vertex budget so big-screen animations never stall and no COOP/COEP headers are needed.
/// - On native desktop / Linux (`not(target_arch = "wasm32")`), dispatches onto a bounded multi-threaded
///   background worker pool and cancels in-flight work automatically if dropped or superseded.
#[derive(Component, Debug)]
pub struct TerrainAsyncBuildTask {
    stage: TerrainBuildStage,
    generation: u64,
    backend: TerrainTaskBackend,
}

impl Drop for TerrainAsyncBuildTask {
    fn drop(&mut self) {
        #[cfg(not(target_arch = "wasm32"))]
        if let TerrainTaskBackend::BackgroundThread { state } = &self.backend {
            state.cancelled.store(true, Ordering::Relaxed);
        }
    }
}

impl TerrainAsyncBuildTask {
    /// Spawns a non-blocking terrain build task according to `config`.
    #[must_use]
    pub fn spawn(
        spec: TerrainMeshBuildSpec,
        stage: TerrainBuildStage,
        config: TerrainAsyncConfig,
    ) -> Self {
        let budget = config.frame_slice_vertex_budget.max(1);
        #[cfg(target_arch = "wasm32")]
        {
            Self {
                stage,
                generation: 0,
                backend: TerrainTaskBackend::FrameSliced {
                    stepper: Some(Box::new(TerrainMeshBuildStepper::new(spec))),
                    vertex_budget: budget,
                },
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            if config.mode.uses_frame_slicing() {
                return Self {
                    stage,
                    generation: 0,
                    backend: TerrainTaskBackend::FrameSliced {
                        stepper: Some(Box::new(TerrainMeshBuildStepper::new(spec))),
                        vertex_budget: budget,
                    },
                };
            }
            let mut stepper = TerrainMeshBuildStepper::new(spec);
            let total_rows = (stepper.rows * 2).max(1);
            let state = Arc::new(SharedTerrainJobState {
                cancelled: AtomicBool::new(false),
                finished: AtomicBool::new(false),
                completed_rows: AtomicUsize::new(0),
                total_rows,
                result: Mutex::new(None),
            });
            let worker_state = Arc::clone(&state);
            let pool = TerrainWorkerPool::global();
            if pool.worker_count > 0 {
                pool.submit(Box::new(move || {
                    const CHUNK_ROWS: usize = 8;
                    while stepper.height_row < stepper.rows {
                        if worker_state.cancelled.load(Ordering::Relaxed) {
                            return;
                        }
                        let used = stepper.step_height_rows(CHUNK_ROWS);
                        worker_state
                            .completed_rows
                            .fetch_add(used, Ordering::Relaxed);
                    }
                    while stepper.shade_row < stepper.rows {
                        if worker_state.cancelled.load(Ordering::Relaxed) {
                            return;
                        }
                        let used = stepper.step_shade_rows(CHUNK_ROWS);
                        worker_state
                            .completed_rows
                            .fetch_add(used, Ordering::Relaxed);
                    }
                    if worker_state.cancelled.load(Ordering::Relaxed) {
                        return;
                    }
                    let built = stepper.into_built_mesh();
                    if worker_state.cancelled.load(Ordering::Relaxed) {
                        return;
                    }
                    *worker_state.result.lock() = Some(built);
                    worker_state.finished.store(true, Ordering::Release);
                }));
                return Self {
                    stage,
                    generation: 0,
                    backend: TerrainTaskBackend::BackgroundThread { state },
                };
            }
            Self {
                stage,
                generation: 0,
                backend: TerrainTaskBackend::FrameSliced {
                    stepper: Some(Box::new(stepper)),
                    vertex_budget: budget,
                },
            }
        }
    }

    /// Tags this task with the owning runtime's `rebuild_generation` so dirty mutations supersede it.
    #[must_use]
    pub const fn with_generation(mut self, generation: u64) -> Self {
        self.generation = generation;
        self
    }

    /// Returns the rebuild request generation associated with this task.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Returns the target stage of this task (`ProceduralHighRes` or `HeightmapDisplaced`).
    #[must_use]
    pub const fn stage(&self) -> TerrainBuildStage {
        self.stage
    }

    /// Returns `true` when executing on a native background worker thread rather than frame-slicing.
    #[must_use]
    pub const fn is_background_threaded(&self) -> bool {
        match &self.backend {
            TerrainTaskBackend::FrameSliced { .. } => false,
            #[cfg(not(target_arch = "wasm32"))]
            TerrainTaskBackend::BackgroundThread { .. } => true,
        }
    }

    /// Returns estimated completion progress in `0.0..=1.0`.
    #[must_use]
    pub fn progress(&self) -> f32 {
        match &self.backend {
            TerrainTaskBackend::FrameSliced { stepper, .. } => stepper
                .as_deref()
                .map_or(1.0, TerrainMeshBuildStepper::progress),
            #[cfg(not(target_arch = "wasm32"))]
            TerrainTaskBackend::BackgroundThread { state } => {
                if state.finished.load(Ordering::Acquire) {
                    1.0
                } else {
                    let done = state.completed_rows.load(Ordering::Relaxed);
                    (done as f32 / state.total_rows.max(1) as f32).clamp(0.0, 1.0)
                }
            }
        }
    }

    /// Polls for completion using an explicit `frame_budget` slice quota in `FrameSliced` mode,
    /// returning `(main_thread_vertex_ops_performed, Option<BuiltTerrainMesh>)`.
    ///
    /// Background-threaded tasks always report `0` main-thread vertex operations and resolve
    /// immediately once finished even when `frame_budget == 0`.
    pub fn poll_with_budget(&mut self, frame_budget: usize) -> (usize, Option<BuiltTerrainMesh>) {
        match &mut self.backend {
            TerrainTaskBackend::FrameSliced { stepper, .. } => {
                let Some(s) = stepper.as_mut() else {
                    return (0, None);
                };
                let (used, finished) = s.step_vertices_counted(frame_budget);
                if finished {
                    (used, stepper.take().map(|done| (*done).into_built_mesh()))
                } else {
                    (used, None)
                }
            }
            #[cfg(not(target_arch = "wasm32"))]
            TerrainTaskBackend::BackgroundThread { state } => {
                if !state.finished.load(Ordering::Acquire) {
                    return (0, None);
                }
                (0, state.result.lock().take())
            }
        }
    }

    /// Polls for completion (or advances one task-local frame-slice budget in `FrameSliced` mode),
    /// returning `Some(BuiltTerrainMesh)` once ready.
    pub fn poll(&mut self) -> Option<BuiltTerrainMesh> {
        let default_budget = match &self.backend {
            TerrainTaskBackend::FrameSliced { vertex_budget, .. } => (*vertex_budget).max(1),
            #[cfg(not(target_arch = "wasm32"))]
            TerrainTaskBackend::BackgroundThread { .. } => 0,
        };
        self.poll_with_budget(default_budget).1
    }
}

/// Evaluates terrain vertex height at local `(x, z)` using optional heightmap and flatten zones.
#[must_use]
pub fn evaluate_terrain_height(
    x: f32,
    z: f32,
    u: f32,
    v: f32,
    heightmap: Option<&Image>,
    height_scale: f32,
    flatten_zones: &[TwinTerrainFlattenZone],
) -> f32 {
    let safe_scale = if height_scale.is_finite() {
        height_scale
    } else {
        68.0
    };
    let y = heightmap
        .and_then(|img| sample_image_normalized_height(img, u, v))
        .map_or(0.0, |norm| norm * safe_scale);

    apply_flatten_zones(x, z, y, flatten_zones)
}

/// Builds a subdivided procedural terrain [`Mesh`] with heightmap displacement and flatten zones.
#[must_use]
pub fn build_terrain_mesh(
    width: f32,
    height: f32,
    subdivisions: u32,
    heightmap: Option<&Image>,
    height_scale: f32,
    flatten_zones: &[TwinTerrainFlattenZone],
) -> Mesh {
    build_terrain_mesh_with_sculpt(
        width,
        height,
        subdivisions,
        heightmap,
        height_scale,
        flatten_zones,
        &[],
        None,
    )
}

/// Extended variant of [`build_terrain_mesh`] supporting interactive sculpt stamps and multi-layer material tints.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn build_terrain_mesh_with_sculpt(
    width: f32,
    height: f32,
    subdivisions: u32,
    heightmap: Option<&Image>,
    height_scale: f32,
    flatten_zones: &[TwinTerrainFlattenZone],
    sculpt_stamps: &[TerrainSculptStamp],
    custom_layer_tints: Option<([f32; 3], Option<[f32; 3]>)>,
) -> Mesh {
    let snapshot = heightmap.and_then(TerrainHeightmapSnapshot::from_image);
    let spec = TerrainMeshBuildSpec::new_procedural_terrain(
        width,
        height,
        subdivisions,
        height_scale,
        snapshot,
        flatten_zones,
        sculpt_stamps,
        custom_layer_tints,
    );
    TerrainMeshBuildStepper::new(spec).build_blocking().mesh
}

fn distance_to_segment_xz(px: f32, pz: f32, a: [f32; 3], b: [f32; 3]) -> f32 {
    let abx = b[0] - a[0];
    let abz = b[2] - a[2];
    let len_sq = abx * abx + abz * abz;
    let t = if len_sq > 1e-6 {
        (((px - a[0]) * abx + (pz - a[2]) * abz) / len_sq).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let cx = a[0] + abx * t;
    let cz = a[2] + abz * t;
    ((px - cx).powi(2) + (pz - cz).powi(2)).sqrt()
}

/// Evaluates splat blend weight (`0.0..=1.0`) at `(x, z)` from [`TwinBrushStroke`] polylines.
#[must_use]
pub fn evaluate_brush_splat_weight(
    x: f32,
    z: f32,
    default_radius: f32,
    strokes: &[TwinBrushStroke],
) -> f32 {
    if !x.is_finite() || !z.is_finite() {
        return 0.0;
    }
    let safe_default_radius = if default_radius.is_finite() {
        default_radius.abs().clamp(0.25, 100.0)
    } else {
        4.0
    };
    let mut weight = 0.0_f32;
    for stroke in strokes {
        let finite_pts: Vec<[f32; 3]> = stroke
            .points
            .iter()
            .copied()
            .filter(|p| p.iter().all(|v| v.is_finite()))
            .collect();
        if finite_pts.is_empty() {
            continue;
        }
        let radius = if stroke.radius.is_finite() && stroke.radius > 0.05 {
            stroke.radius.clamp(0.05, 100.0)
        } else {
            safe_default_radius
        };
        let strength = if stroke.strength.is_finite() {
            stroke.strength.clamp(-1.0, 1.0)
        } else {
            1.0
        };
        let min_dist = if finite_pts.len() == 1 {
            let p = finite_pts[0];
            ((x - p[0]).powi(2) + (z - p[2]).powi(2)).sqrt()
        } else {
            finite_pts
                .windows(2)
                .map(|pair| distance_to_segment_xz(x, z, pair[0], pair[1]))
                .fold(f32::INFINITY, f32::min)
        };
        if min_dist < radius {
            let t = (min_dist / radius).clamp(0.0, 1.0);
            let falloff = 1.0 - (t * t * (3.0 - 2.0 * t));
            if strength >= 0.0 {
                weight = weight.max(falloff * strength);
            } else {
                weight = (weight - falloff * (-strength)).max(0.0);
            }
        }
    }
    weight.clamp(0.0, 1.0)
}

/// Builds a splat-blended surface decal [`Mesh`] for a [`TwinNodePayload::MaterialBrush`].
#[must_use]
pub fn build_material_brush_mesh(
    brush_radius: f32,
    strokes: &[TwinBrushStroke],
) -> (Mesh, Vec3, Vec3) {
    let safe_radius = if brush_radius.is_finite() {
        brush_radius.abs().clamp(1.0, 100.0)
    } else {
        4.0
    };
    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut sum_y = 0.0_f32;
    let mut pt_count = 0_usize;

    let has_positive_stroke = strokes
        .iter()
        .any(|st| !st.strength.is_finite() || st.strength >= 0.0);

    for stroke in strokes {
        if has_positive_stroke && stroke.strength.is_finite() && stroke.strength < 0.0 {
            continue;
        }
        let r = if stroke.radius.is_finite() && stroke.radius > 0.05 {
            stroke.radius.clamp(0.05, 100.0)
        } else {
            safe_radius
        };
        for p in &stroke.points {
            if !p.iter().all(|v| v.is_finite()) {
                continue;
            }
            min_x = min_x.min(p[0] - r);
            max_x = max_x.max(p[0] + r);
            min_z = min_z.min(p[2] - r);
            max_z = max_z.max(p[2] + r);
            sum_y += p[1];
            pt_count += 1;
        }
    }

    if pt_count == 0 {
        min_x = -safe_radius;
        max_x = safe_radius;
        min_z = -safe_radius;
        max_z = safe_radius;
    }

    let avg_y = if pt_count > 0 {
        sum_y / pt_count as f32 + 0.04
    } else {
        0.04
    };
    let span_x = (max_x - min_x).max(1.0);
    let span_z = (max_z - min_z).max(1.0);
    let segs = 40_usize;
    let cols = segs + 1;
    let rows = segs + 1;

    let mut positions = Vec::with_capacity(cols * rows);
    let mut normals = Vec::with_capacity(cols * rows);
    let mut uv0 = Vec::with_capacity(cols * rows);
    let mut colors = Vec::with_capacity(cols * rows);

    for r in 0..rows {
        let v = r as f32 / segs as f32;
        let z = min_z + v * span_z;
        for c in 0..cols {
            let u = c as f32 / segs as f32;
            let x = min_x + u * span_x;
            let w = if pt_count > 0 {
                evaluate_brush_splat_weight(x, z, brush_radius, strokes)
            } else {
                let r_dist = (x * x + z * z).sqrt();
                let edge_mod = terrain_noise2(x * 0.9, z * 0.9, 91) - 0.5;
                let eff_r = (safe_radius * (0.90 + 0.14 * edge_mod)).max(0.25);
                let t = (r_dist / eff_r).clamp(0.0, 1.0);
                (1.0 - t * t * (3.0 - 2.0 * t)) * 0.92
            };
            positions.push([x, avg_y, z]);
            normals.push([0.0, 1.0, 0.0]);
            uv0.push([x * 0.22, z * 0.22]);
            colors.push([1.0, 1.0, 1.0, w]);
        }
    }

    let mut indices = Vec::with_capacity(segs * segs * 6);
    for r in 0..segs {
        for c in 0..segs {
            let i0 = (r * cols + c) as u32;
            let i1 = i0 + 1;
            let i2 = ((r + 1) * cols + c) as u32;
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
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    let _ = mesh.generate_tangents();

    let center = Vec3::new((min_x + max_x) * 0.5, avg_y, (min_z + max_z) * 0.5);
    let size = Vec3::new(span_x, 0.25, span_z);
    (mesh, center, size)
}

struct ResolvedTerrainParams {
    slot: usize,
    node_id: String,
    width: f32,
    height: f32,
    target_subdivisions: u32,
    local_transform: Transform,
    initial_global_affine: bevy::math::Affine3A,
    initial_global_tf: GlobalTransform,
    height_scale: f32,
    height_scale_override: bool,
    flat_datum: bool,
    terrain_seed: u32,
    normalized_heightmap_url: Option<String>,
    terrain_json_path: Option<String>,
    heightmap_handle: Option<Handle<Image>>,
    flatten_zones: Vec<TwinTerrainFlattenZone>,
    sculpt_commands: Vec<TerrainSculptCommand>,
    layer_paint_stamps: Vec<TerrainLayerPaintStamp>,
    layer_palette: Vec<[f32; 3]>,
    layer_visibility: Vec<bool>,
    custom_layer_tints: Option<([f32; 3], Option<[f32; 3]>)>,
    thermal_erosion_iters: u32,
    mat_resolve_node: TwinSceneNode,
    resolved_mat_def: Option<digitaltwin_scene::TwinMaterialDef>,
    material_signature: u64,
    is_night: bool,
    weather_mods: crate::env::SlotSurfaceModifiers,
    selected: bool,
    hovered: bool,
    suppress_shadow_casting: bool,
    receive_shadows: bool,
}

fn compute_terrain_material_signature(
    mat_resolve_node: &TwinSceneNode,
    resolved_mat_def: Option<&digitaltwin_scene::TwinMaterialDef>,
    is_night: bool,
    weather_mods: crate::env::SlotSurfaceModifiers,
    selected: bool,
    hovered: bool,
) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut h = DefaultHasher::new();
    mat_resolve_node.material_id.hash(&mut h);
    mat_resolve_node.opacity.to_bits().hash(&mut h);
    is_night.hash(&mut h);
    selected.hash(&mut h);
    hovered.hash(&mut h);
    ((weather_mods.wetness.clamp(0.0, 1.0) * 20.0).round() as u8).hash(&mut h);
    ((weather_mods.snow_cover.clamp(0.0, 1.0) * 20.0).round() as u8).hash(&mut h);
    if let Some(mdef) = resolved_mat_def {
        1_u8.hash(&mut h);
        mdef.id.hash(&mut h);
        std::mem::discriminant(&mdef.kind).hash(&mut h);
        if let Some(pbr) = mdef.pbr.as_ref() {
            1_u8.hash(&mut h);
            pbr.albedo_color.hash(&mut h);
            pbr.albedo_texture_url.hash(&mut h);
            pbr.normal_texture_url.hash(&mut h);
            pbr.roughness_metallic_texture_url.hash(&mut h);
            pbr.metallic.to_bits().hash(&mut h);
            pbr.roughness.to_bits().hash(&mut h);
            pbr.albedo_uv_scale[0].to_bits().hash(&mut h);
            pbr.albedo_uv_scale[1].to_bits().hash(&mut h);
            pbr.emissive_color.hash(&mut h);
            pbr.emissive_intensity.to_bits().hash(&mut h);
            std::mem::discriminant(&pbr.alpha_mode).hash(&mut h);
            pbr.backface_culling.hash(&mut h);
        } else {
            0_u8.hash(&mut h);
        }
    } else {
        0_u8.hash(&mut h);
    }
    h.finish()
}

fn resolve_terrain_spawn_params(
    ctx: &NodeSpawnContext<'_, '_, '_>,
) -> Option<ResolvedTerrainParams> {
    let Some(TwinNodePayload::Terrain {
        width,
        height,
        subdivisions,
        heightmap_url,
        flatten_zones,
    }) = &ctx.node.payload
    else {
        return None;
    };

    let scale = Vec3::new(
        if ctx.node.scale[0].is_finite() && ctx.node.scale[0].abs() > 1e-4 {
            ctx.node.scale[0]
        } else {
            1.0
        },
        if ctx.node.scale[1].is_finite() && ctx.node.scale[1].abs() > 1e-4 {
            ctx.node.scale[1]
        } else {
            1.0
        },
        if ctx.node.scale[2].is_finite() && ctx.node.scale[2].abs() > 1e-4 {
            ctx.node.scale[2]
        } else {
            1.0
        },
    );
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

    let height_scale = read_terrain_height_scale(ctx.node);
    let height_scale_override = matches!(
        ctx.node.extra_props.get("heightmapScaleOverride"),
        Some(TwinPropValue::Bool(true))
    );
    let flat_datum = read_terrain_flat_datum(ctx.node);
    let terrain_seed = read_terrain_seed(ctx.node);
    let terrain_json_path = read_terrain_json_path(ctx.node);
    let sculpt_commands = parse_terrain_sculpt_commands(ctx.node, initial_global_affine);
    let layer_paint_stamps = parse_terrain_layer_paint_stamps(ctx.node, initial_global_affine);
    let thermal_erosion_iters = if sculpt_commands
        .iter()
        .any(|c| c.kind == TerrainSculptKind::Displace && c.value.abs() > 1e-4)
    {
        2
    } else {
        0
    };

    // Inspect direct child materials AND ShanHaiBi's 2-level `pbr-material-proxy` -> `terrain-material-layer`
    // grandchildren (`草地`/`土地`/custom layers) for library PBR overrides, per-layer splat palette,
    // or custom albedo/normal/UV-scale edits.
    let mut proxy_container_ids: Vec<&str> = Vec::new();
    let mut layer_mat_ids: Vec<&str> = Vec::new();
    let mut layer_palette: Vec<[f32; 3]> = Vec::new();
    let mut layer_visibility: Vec<bool> = Vec::new();
    for child in &ctx.twin_doc.nodes {
        if child.parent_id.as_deref() == Some(ctx.node.id.as_str()) && child.visible {
            if matches!(
                child.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s == "pbr-material-proxy"
            ) {
                proxy_container_ids.push(child.id.as_str());
            } else if let Some(mid) = child.material_id.as_deref().filter(|s| !s.is_empty()) {
                layer_mat_ids.push(mid);
            }
        }
    }
    let mut custom_layer_albedo: Option<String> = None;
    let mut custom_layer_normal: Option<String> = None;
    let mut custom_layer_uv_scale: Option<[f32; 2]> = None;
    if !proxy_container_ids.is_empty() {
        for layer in &ctx.twin_doc.nodes {
            let Some(pid) = layer.parent_id.as_deref() else {
                continue;
            };
            if !proxy_container_ids.contains(&pid) {
                continue;
            }
            let is_layer_visible = layer.visible;
            let mut resolved_layer_rgb: Option<[f32; 3]> = None;
            if let Some(TwinPropValue::Str(mid)) = layer.extra_props.get("proxyMaterialId")
                && !mid.trim().is_empty()
            {
                let trimmed_mid = mid.trim();
                if is_layer_visible {
                    layer_mat_ids.push(trimmed_mid);
                }
                if let Some(mdef) = ctx.material_map.get(trimmed_mid)
                    && let Some(pbr) = mdef.pbr.as_ref()
                    && let Some(c) = crate::postfx::parse_hex_color(&pbr.albedo_color)
                {
                    let lin = c.to_linear();
                    resolved_layer_rgb = Some([lin.red, lin.green, lin.blue]);
                }
            }
            if resolved_layer_rgb.is_none()
                && let Some(TwinPropValue::Str(hex)) = layer
                    .extra_props
                    .get("albedo-color")
                    .or_else(|| layer.extra_props.get("albedoColor"))
                && let Some(c) = crate::postfx::parse_hex_color(hex)
            {
                let lin = c.to_linear();
                resolved_layer_rgb = Some([lin.red, lin.green, lin.blue]);
            }
            if let Some(TwinPropValue::Str(url)) = layer.extra_props.get("albedo-texture") {
                let trimmed = url.trim();
                if trimmed.eq_ignore_ascii_case("builtin://terrain-grass") {
                    resolved_layer_rgb.get_or_insert([0.22, 0.40, 0.12]);
                } else if trimmed.eq_ignore_ascii_case("builtin://terrain-land") {
                    resolved_layer_rgb.get_or_insert([0.44, 0.38, 0.27]);
                } else if is_layer_visible && !trimmed.is_empty() && custom_layer_albedo.is_none() {
                    custom_layer_albedo = Some(trimmed.to_owned());
                }
            }
            let fallback_rgb = if layer.name.contains("土") || layer.name.contains("岩") {
                [0.44, 0.38, 0.27]
            } else if layer.name.contains("雪") {
                [0.88, 0.91, 0.96]
            } else if layer.name.contains("沙") {
                [0.64, 0.56, 0.38]
            } else {
                [0.22, 0.40, 0.12]
            };
            layer_palette.push(resolved_layer_rgb.unwrap_or(fallback_rgb));
            layer_visibility.push(is_layer_visible);
            if !is_layer_visible {
                continue;
            }
            if custom_layer_normal.is_none()
                && let Some(TwinPropValue::Str(url)) = layer.extra_props.get("bump-texture")
            {
                let trimmed = url.trim();
                if !trimmed.is_empty()
                    && !trimmed.eq_ignore_ascii_case("builtin://terrain-grass-normal")
                    && !trimmed.eq_ignore_ascii_case("builtin://terrain-land-normal")
                {
                    custom_layer_normal = Some(trimmed.to_owned());
                }
            }
            if custom_layer_uv_scale.is_none()
                && let Some(uv) = match layer.extra_props.get("texture-uvScale") {
                    Some(TwinPropValue::FloatList(v)) if v.len() >= 2 => {
                        Some([v[0] as f32, v[1] as f32])
                    }
                    Some(TwinPropValue::Vec3(v)) => Some([v[0], v[1]]),
                    _ => None,
                }
                && uv[0].is_finite()
                && uv[1].is_finite()
                && uv[0] > 0.0
                && uv[1] > 0.0
                && ((uv[0] - 1.0).abs() > 1e-3 || (uv[1] - 1.0).abs() > 1e-3)
            {
                custom_layer_uv_scale = Some(uv);
            }
        }
    }
    let mut layer_rgb: Vec<[f32; 3]> = Vec::new();
    let mut primary_textured_mat_id: Option<&str> = None;
    for mid in &layer_mat_ids {
        if let Some(mdef) = ctx.material_map.get(mid)
            && let Some(pbr) = mdef.pbr.as_ref()
        {
            if primary_textured_mat_id.is_none() && pbr.albedo_texture_url.is_some() {
                primary_textured_mat_id = Some(*mid);
                // Neutral near-white vertex color multiplier when an explicit PBR texture is dragged onto terrain
                layer_rgb.push([0.88, 0.90, 0.88]);
            } else if let Some(c) = crate::postfx::parse_hex_color(&pbr.albedo_color) {
                let lin = c.to_linear();
                layer_rgb.push([lin.red, lin.green, lin.blue]);
            }
        }
    }
    let custom_layer_tints = layer_rgb
        .first()
        .copied()
        .map(|first| (first, layer_rgb.get(1).copied()));

    let mut mat_resolve_node = ctx.node.clone();
    let current_is_default_surface_proxy = mat_resolve_node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id))
        .is_some_and(|m| {
            matches!(
                m.extra_props.get("isSurfaceProxyMaterial"),
                Some(TwinPropValue::Bool(true))
            )
        });
    if (mat_resolve_node.material_id.is_none() || current_is_default_surface_proxy)
        && let Some(layer_mid) = primary_textured_mat_id
    {
        mat_resolve_node.material_id = Some(layer_mid.to_owned());
    }
    let mut resolved_mat_def = mat_resolve_node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id).copied())
        .cloned();
    if custom_layer_albedo.is_some()
        || custom_layer_normal.is_some()
        || custom_layer_uv_scale.is_some()
    {
        let mut base_mat = resolved_mat_def.unwrap_or_else(|| digitaltwin_scene::TwinMaterialDef {
            id: format!("__terrain_layer_override_{}", ctx.node.id),
            name: "地形材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Pbr,
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig::default()),
            ..digitaltwin_scene::TwinMaterialDef::default()
        });
        let pbr = base_mat
            .pbr
            .get_or_insert_with(digitaltwin_scene::TwinPbrMaterialConfig::default);
        let has_custom_albedo = custom_layer_albedo.is_some();
        if let Some(url) = custom_layer_albedo {
            pbr.albedo_texture_url = Some(url);
        }
        if let Some(url) = custom_layer_normal {
            pbr.normal_texture_url = Some(url);
        }
        if let Some(uv) = custom_layer_uv_scale {
            pbr.albedo_uv_scale = if has_custom_albedo {
                uv
            } else {
                [
                    (pbr.albedo_uv_scale[0] * uv[0]).clamp(0.05, 512.0),
                    (pbr.albedo_uv_scale[1] * uv[1]).clamp(0.05, 512.0),
                ]
            };
        }
        mat_resolve_node.material_id = Some(base_mat.id.clone());
        resolved_mat_def = Some(base_mat);
    }
    let material_signature = compute_terrain_material_signature(
        &mat_resolve_node,
        resolved_mat_def.as_ref(),
        ctx.is_night,
        ctx.weather_mods,
        ctx.selected,
        ctx.hovered,
    );

    let normalized_heightmap_url = heightmap_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let heightmap_handle = normalized_heightmap_url
        .as_deref()
        .and_then(|u| ctx.binary_hub?.resolve_image(u, true));

    Some(ResolvedTerrainParams {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        width: *width,
        height: *height,
        target_subdivisions: (*subdivisions).clamp(1, 256),
        local_transform,
        initial_global_affine,
        initial_global_tf,
        height_scale,
        height_scale_override,
        flat_datum,
        terrain_seed,
        normalized_heightmap_url,
        terrain_json_path,
        heightmap_handle,
        flatten_zones: flatten_zones.clone(),
        sculpt_commands,
        layer_paint_stamps,
        layer_palette,
        layer_visibility,
        custom_layer_tints,
        thermal_erosion_iters,
        mat_resolve_node,
        resolved_mat_def,
        material_signature,
        is_night: ctx.is_night,
        weather_mods: ctx.weather_mods,
        selected: ctx.selected,
        hovered: ctx.hovered,
        suppress_shadow_casting: should_suppress_shadow_casting(ctx.node),
        receive_shadows: ctx.node.receive_shadows,
    })
}

/// Updates an existing `TwinNodeKind::Terrain` entity **in-place without despawning any entity
/// or downgrading its high-resolution mesh to a `16×16` preview**, eliminating canvas flicker
/// during sculpting, smoothing, flattening, hole carving, material-layer painting, and presets.
pub fn queue_terrain_in_place_update(
    entity: Entity,
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
) -> bool {
    let Some(resolved) = resolve_terrain_spawn_params(ctx) else {
        return false;
    };
    ctx.visual_registry.update_terrain_collider_transform(
        resolved.slot,
        &resolved.node_id,
        resolved.initial_global_affine,
    );
    ctx.commands.queue(move |world: &mut World| {
        let needs_material_update = {
            let Ok(mut entity_mut) = world.get_entity_mut(entity) else {
                return;
            };
            let Some(mut rt) = entity_mut.get_mut::<TerrainSurfaceRuntime>() else {
                return;
            };
            rt.width = resolved.width;
            rt.height = resolved.height;
            rt.subdivisions = resolved.target_subdivisions;
            rt.height_scale = resolved.height_scale;
            rt.height_scale_override = resolved.height_scale_override;
            rt.flat_datum = resolved.flat_datum;
            rt.terrain_seed = resolved.terrain_seed;
            rt.heightmap_url = resolved.normalized_heightmap_url;
            rt.terrain_json_path = resolved.terrain_json_path;
            rt.heightmap_handle = resolved.heightmap_handle;
            rt.flatten_zones = resolved.flatten_zones;
            rt.sculpt_stamps.clear();
            rt.sculpt_commands = resolved.sculpt_commands;
            rt.layer_paint_stamps = resolved.layer_paint_stamps;
            rt.layer_palette = resolved.layer_palette;
            rt.layer_visibility = resolved.layer_visibility;
            rt.custom_layer_tints = resolved.custom_layer_tints;
            rt.thermal_erosion_iters = resolved.thermal_erosion_iters;
            rt.prefer_sync_rebuild =
                resolved.target_subdivisions <= MAX_SYNC_INTERACTIVE_TERRAIN_SUBDIVISIONS;
            rt.mark_dirty_for_rebuild();

            let mat_changed = rt.material_signature != resolved.material_signature;
            rt.material_signature = resolved.material_signature;

            if entity_mut.contains::<TerrainAsyncBuildTask>() {
                entity_mut.remove::<TerrainAsyncBuildTask>();
            }
            if let Some(mut tf) = entity_mut.get_mut::<Transform>() {
                if *tf != resolved.local_transform {
                    *tf = resolved.local_transform;
                }
            } else {
                entity_mut.insert(resolved.local_transform);
            }
            if let Some(mut gt) = entity_mut.get_mut::<GlobalTransform>() {
                if *gt != resolved.initial_global_tf {
                    *gt = resolved.initial_global_tf;
                }
            } else {
                entity_mut.insert(resolved.initial_global_tf);
            }
            let has_no_cast = entity_mut.contains::<NotShadowCaster>();
            if resolved.suppress_shadow_casting && !has_no_cast {
                entity_mut.insert(NotShadowCaster);
            } else if !resolved.suppress_shadow_casting && has_no_cast {
                entity_mut.remove::<NotShadowCaster>();
            }
            let has_no_recv = entity_mut.contains::<NotShadowReceiver>();
            if !resolved.receive_shadows && !has_no_recv {
                entity_mut.insert(NotShadowReceiver);
            } else if resolved.receive_shadows && has_no_recv {
                entity_mut.remove::<NotShadowReceiver>();
            }
            mat_changed
        };

        if needs_material_update {
            let new_mat_handle =
                world.resource_scope::<Assets<StandardMaterial>, _>(|world, mut materials| {
                    let binary_hub = world.get_resource::<BinaryAssetHub>();
                    let mut local_map = bevy::platform::collections::HashMap::new();
                    if let Some(mdef) = resolved.resolved_mat_def.as_ref() {
                        local_map.insert(mdef.id.as_str(), mdef);
                    }
                    resolve_node_material(
                        &MaterialResolveInput {
                            node: &resolved.mat_resolve_node,
                            material_map: &local_map,
                            is_night: resolved.is_night,
                            weather_mods: resolved.weather_mods,
                            selected: resolved.selected,
                            hovered: resolved.hovered,
                            binary_hub,
                        },
                        &mut materials,
                    )
                });
            if let Ok(mut entity_mut) = world.get_entity_mut(entity) {
                entity_mut.insert(MeshMaterial3d(new_mat_handle.clone()));
            }
            if let Some(mut reg) = world.get_resource_mut::<NodeVisualRegistry>() {
                reg.register_material(resolved.slot, &resolved.node_id, new_mat_handle);
            }
        }
    });
    true
}

/// Spawns a `TwinNodeKind::Terrain` node with subdivided geometry, flatten zones, and deferred heightmap.
pub fn spawn_terrain_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(resolved) = resolve_terrain_spawn_params(ctx) else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let json_snapshot_and_scale = resolved
        .terrain_json_path
        .as_deref()
        .and_then(|p| ctx.binary_hub?.get_json_blob(p))
        .and_then(TerrainHeightmapSnapshot::from_json_bytes);
    let preview_height_scale = if resolved.height_scale_override {
        resolved.height_scale
    } else {
        json_snapshot_and_scale
            .as_ref()
            .and_then(|(_, s)| *s)
            .unwrap_or(resolved.height_scale)
    };
    let preview_snapshot = json_snapshot_and_scale.map(|(snap, _)| snap);

    let target_subdivisions = resolved.target_subdivisions;
    let preview_subdivisions = target_subdivisions.min(DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS);
    let preview_built = TerrainMeshBuildStepper::new(
        TerrainMeshBuildSpec::new_procedural_terrain(
            resolved.width,
            resolved.height,
            preview_subdivisions,
            preview_height_scale,
            preview_snapshot,
            &resolved.flatten_zones,
            &[],
            resolved.custom_layer_tints,
        )
        .with_flat_datum(resolved.flat_datum)
        .with_terrain_seed(resolved.terrain_seed)
        .with_sculpt_commands(resolved.sculpt_commands.clone())
        .with_layer_paint_stamps(resolved.layer_paint_stamps.clone())
        .with_layer_palette(resolved.layer_palette.clone())
        .with_layer_visibility(resolved.layer_visibility.clone())
        .with_thermal_erosion(resolved.thermal_erosion_iters),
    )
    .build_blocking();
    let preview_aabb = preview_built.aabb;
    let preview_collider_data = preview_built
        .mesh
        .attribute(Mesh::ATTRIBUTE_POSITION)
        .and_then(|attr| match attr {
            VertexAttributeValues::Float32x3(pts) => Some((
                pts.clone(),
                preview_built.hole_cells.clone(),
                preview_built.width,
                preview_built.depth,
                preview_built.subdivisions,
            )),
            _ => None,
        });
    let mesh_handle = ctx.meshes.add(preview_built.mesh);

    let mat_handle = if let Some(override_mat) = resolved.resolved_mat_def.as_ref() {
        let mut local_map = ctx.material_map.clone();
        local_map.insert(override_mat.id.as_str(), override_mat);
        resolve_node_material(
            &MaterialResolveInput {
                node: &resolved.mat_resolve_node,
                material_map: &local_map,
                is_night: resolved.is_night,
                weather_mods: resolved.weather_mods,
                selected: resolved.selected,
                hovered: resolved.hovered,
                binary_hub: ctx.binary_hub,
            },
            ctx.materials,
        )
    } else {
        resolve_node_material(
            &MaterialResolveInput {
                node: &resolved.mat_resolve_node,
                material_map: ctx.material_map,
                is_night: resolved.is_night,
                weather_mods: resolved.weather_mods,
                selected: resolved.selected,
                hovered: resolved.hovered,
                binary_hub: ctx.binary_hub,
            },
            ctx.materials,
        )
    };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_handle.clone()),
        MeshMaterial3d(mat_handle.clone()),
        preview_aabb,
        resolved.local_transform,
        resolved.initial_global_tf,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: resolved.slot,
            layer_id: resolved.node_id.clone(),
            is_root: true,
        },
        TerrainSurfaceRuntime {
            slot: resolved.slot,
            node_id: resolved.node_id.clone(),
            width: resolved.width,
            height: resolved.height,
            subdivisions: target_subdivisions,
            current_subdivisions: preview_subdivisions,
            height_scale: resolved.height_scale,
            height_scale_override: resolved.height_scale_override,
            flat_datum: resolved.flat_datum,
            terrain_seed: resolved.terrain_seed,
            heightmap_url: resolved.normalized_heightmap_url,
            terrain_json_path: resolved.terrain_json_path,
            heightmap_handle: resolved.heightmap_handle,
            flatten_zones: resolved.flatten_zones,
            sculpt_stamps: Vec::new(),
            sculpt_commands: resolved.sculpt_commands,
            layer_paint_stamps: resolved.layer_paint_stamps,
            layer_palette: resolved.layer_palette,
            layer_visibility: resolved.layer_visibility,
            custom_layer_tints: resolved.custom_layer_tints,
            thermal_erosion_iters: resolved.thermal_erosion_iters,
            mesh_handle,
            mesh_revision: 1,
            rebuild_generation: 0,
            prefer_sync_rebuild: false,
            material_signature: resolved.material_signature,
            applied: false,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if resolved.suppress_shadow_casting {
        ecmd.insert(NotShadowCaster);
    }
    if !resolved.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let entity = ecmd.id();

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat_handle);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        compute_world_bounds_from_aabb(&preview_aabb, resolved.initial_global_affine),
    );
    if let Some((pts, hole_cells, w, d, subs)) = preview_collider_data
        && let Some(collider) = TerrainHeightfieldCollider::from_positions(
            ctx.node.id.clone(),
            w,
            d,
            subs,
            &pts,
            hole_cells,
            resolved.initial_global_affine,
        )
    {
        ctx.visual_registry.set_terrain_collider(ctx.slot, collider);
    }

    NodeSpawnOutcome::Handled
}

struct MaterialBrushPartition {
    is_water_channel: bool,
    material_id: Option<String>,
    strokes: Vec<TwinBrushStroke>,
}

fn partition_material_brush_strokes(
    node: &TwinSceneNode,
    target_material_id: Option<&str>,
    strokes: &[TwinBrushStroke],
) -> Vec<MaterialBrushPartition> {
    let default_is_water = matches!(
        node.extra_props.get("activeBrushChannel"),
        Some(TwinPropValue::Str(s)) if s == "water"
    );
    let default_target_mat = target_material_id
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    let fallback = || {
        vec![MaterialBrushPartition {
            is_water_channel: default_is_water,
            material_id: if default_is_water {
                None
            } else {
                default_target_mat.clone()
            },
            strokes: strokes.to_vec(),
        }]
    };
    if strokes.is_empty() {
        return fallback();
    }
    let stroke_channels = match node.extra_props.get("strokeChannels") {
        Some(TwinPropValue::StrList(list)) if !list.is_empty() => Some(list.as_slice()),
        _ => None,
    };
    let stroke_mat_ids = match node.extra_props.get("strokeMaterialIds") {
        Some(TwinPropValue::StrList(list)) if !list.is_empty() => Some(list.as_slice()),
        _ => None,
    };
    if stroke_channels.is_none() && stroke_mat_ids.is_none() {
        return fallback();
    }

    let mut groups: Vec<MaterialBrushPartition> = Vec::new();
    for (idx, stroke) in strokes.iter().enumerate() {
        let ch_is_water = stroke_channels
            .and_then(|list| list.get(idx))
            .map_or(default_is_water, |ch| ch == "water");
        let mat_id = if ch_is_water {
            None
        } else {
            stroke_mat_ids
                .and_then(|list| list.get(idx))
                .filter(|id| !id.is_empty())
                .cloned()
                .or_else(|| default_target_mat.clone())
        };
        if let Some(existing) = groups
            .iter_mut()
            .find(|g| g.is_water_channel == ch_is_water && g.material_id == mat_id)
        {
            existing.strokes.push(stroke.clone());
        } else {
            groups.push(MaterialBrushPartition {
                is_water_channel: ch_is_water,
                material_id: mat_id,
                strokes: vec![stroke.clone()],
            });
        }
    }

    if groups.len() > 1 {
        groups.retain(|g| {
            g.strokes
                .iter()
                .any(|st| !st.strength.is_finite() || st.strength >= 0.0)
        });
    }
    if groups.is_empty() {
        return fallback();
    }
    groups
}

struct BuiltMaterialBrushPart {
    mesh_handle: Handle<Mesh>,
    material_handle: Handle<StandardMaterial>,
    local_center: Vec3,
    local_size: Vec3,
    y_offset: f32,
}

/// Spawns a `TwinNodeKind::MaterialBrush` splat-layer overlay referencing `target_material_id`.
pub fn spawn_material_brush_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::MaterialBrush {
        brush_radius,
        target_material_id,
        strokes,
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let partitions =
        partition_material_brush_strokes(ctx.node, target_material_id.as_deref(), strokes);

    let mut built_parts: Vec<BuiltMaterialBrushPart> = Vec::with_capacity(partitions.len());
    for (idx, part) in partitions.iter().enumerate() {
        let y_offset = idx as f32 * 0.008;
        let (mut mesh, mut local_center, local_size) =
            build_material_brush_mesh(*brush_radius, &part.strokes);
        if y_offset > 0.0 {
            if let Some(VertexAttributeValues::Float32x3(positions)) =
                mesh.attribute_mut(Mesh::ATTRIBUTE_POSITION)
            {
                for pos in positions.iter_mut() {
                    pos[1] += y_offset;
                }
            }
            local_center.y += y_offset;
        }
        let mesh_handle = ctx.meshes.add(mesh);

        let mut mat_node = ctx.node.clone();
        if !part.is_water_channel
            && let Some(target_id) = part.material_id.as_ref().filter(|id| !id.is_empty())
        {
            mat_node.material_id = Some(target_id.clone());
        }
        let std_handle = resolve_node_material(
            &MaterialResolveInput {
                node: &mat_node,
                material_map: ctx.material_map,
                is_night: ctx.is_night,
                weather_mods: ctx.weather_mods,
                selected: ctx.selected,
                hovered: ctx.hovered,
                binary_hub: ctx.binary_hub,
            },
            ctx.materials,
        );
        if let Some(mut mat) = ctx.materials.get_mut(&std_handle) {
            mat.alpha_mode = AlphaMode::Blend;
            mat.depth_bias = (mat.depth_bias + 1.0 + idx as f32 * 0.25).max(1.0);
        }
        built_parts.push(BuiltMaterialBrushPart {
            mesh_handle,
            material_handle: std_handle,
            local_center,
            local_size,
            y_offset,
        });
    }

    let primary = &built_parts[0];
    let primary_mesh = primary.mesh_handle.clone();
    let primary_mat = primary.material_handle.clone();
    let mut bounds_min = primary.local_center - primary.local_size * 0.5;
    let mut bounds_max = primary.local_center + primary.local_size * 0.5;
    for part in built_parts.iter().skip(1) {
        bounds_min = bounds_min.min(part.local_center - part.local_size * 0.5);
        bounds_max = bounds_max.max(part.local_center + part.local_size * 0.5);
    }
    let union_center = (bounds_min + bounds_max) * 0.5;
    let union_size = (bounds_max - bounds_min).max(Vec3::new(0.5, 0.25, 0.5));

    let extra_mesh_handles: Vec<(Handle<Mesh>, f32)> = built_parts
        .iter()
        .skip(1)
        .map(|part| (part.mesh_handle.clone(), part.y_offset))
        .collect();

    let scale = Vec3::new(
        if ctx.node.scale[0].is_finite() && ctx.node.scale[0].abs() > 1e-4 {
            ctx.node.scale[0]
        } else {
            1.0
        },
        if ctx.node.scale[1].is_finite() && ctx.node.scale[1].abs() > 1e-4 {
            ctx.node.scale[1]
        } else {
            1.0
        },
        if ctx.node.scale[2].is_finite() && ctx.node.scale[2].abs() > 1e-4 {
            ctx.node.scale[2]
        } else {
            1.0
        },
    );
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

    let mut extra_part_entities: Vec<Entity> =
        Vec::with_capacity(built_parts.len().saturating_sub(1));
    let mut ecmd = ctx.commands.spawn((
        Mesh3d(primary_mesh.clone()),
        MeshMaterial3d(primary_mat),
        local_transform,
        initial_global_tf,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        NotShadowCaster,
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let entity = ecmd.id();

    for part in built_parts.iter().skip(1) {
        let mut sub_cmd = ctx.commands.spawn((
            Mesh3d(part.mesh_handle.clone()),
            MeshMaterial3d(part.material_handle.clone()),
            Transform::IDENTITY,
            initial_global_tf,
            Visibility::Inherited,
            ctx.render_layer.clone(),
            NotShadowCaster,
            ChildOf(entity),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: false,
            },
        ));
        if !ctx.node.receive_shadows {
            sub_cmd.insert(NotShadowReceiver);
        }
        extra_part_entities.push(sub_cmd.id());
    }
    ctx.commands.entity(entity).insert(MaterialBrushRuntime {
        slot: ctx.slot,
        node_id: ctx.node.id.clone(),
        brush_radius: if brush_radius.is_finite() {
            brush_radius.abs().clamp(1.0, 100.0)
        } else {
            4.0
        },
        target_material_id: target_material_id.clone(),
        strokes: strokes.clone(),
        mesh_handle: primary_mesh,
        extra_mesh_handles,
        extra_part_entities,
        conformed_signature: 0,
    });

    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    for part in &built_parts {
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, part.material_handle.clone());
    }
    let brush_local_aabb = Aabb::from_min_max(
        union_center - union_size * 0.5,
        union_center + union_size * 0.5,
    );
    let mut brush_world_bounds =
        compute_world_bounds_from_aabb(&brush_local_aabb, initial_global_affine);
    brush_world_bounds.size[0] = brush_world_bounds.size[0].max(0.5);
    brush_world_bounds.size[1] = brush_world_bounds.size[1].max(0.25);
    brush_world_bounds.size[2] = brush_world_bounds.size[2].max(0.5);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, brush_world_bounds);

    NodeSpawnOutcome::Handled
}

/// Queues a zero-despawn in-place update for an existing `MaterialBrush` entity so painting strokes,
/// changing brush radius, clicking `截取地形`, or editing its water/PBR materials never flashes.
pub fn queue_material_brush_in_place_update(
    entity: Entity,
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
) -> bool {
    let Some(TwinNodePayload::MaterialBrush {
        brush_radius,
        target_material_id,
        strokes,
    }) = &ctx.node.payload
    else {
        return false;
    };

    let partitions =
        partition_material_brush_strokes(ctx.node, target_material_id.as_deref(), strokes);
    let mut parts = Vec::with_capacity(partitions.len());
    let mut bounds_min = Vec3::splat(f32::INFINITY);
    let mut bounds_max = Vec3::splat(f32::NEG_INFINITY);

    for (idx, part) in partitions.iter().enumerate() {
        let y_offset = idx as f32 * 0.008;
        let (mut mesh, mut local_center, local_size) =
            build_material_brush_mesh(*brush_radius, &part.strokes);
        if y_offset > 0.0 {
            if let Some(VertexAttributeValues::Float32x3(positions)) =
                mesh.attribute_mut(Mesh::ATTRIBUTE_POSITION)
            {
                for pos in positions.iter_mut() {
                    pos[1] += y_offset;
                }
            }
            local_center.y += y_offset;
        }
        bounds_min = bounds_min.min(local_center - local_size * 0.5);
        bounds_max = bounds_max.max(local_center + local_size * 0.5);

        let mut mat_node = ctx.node.clone();
        if !part.is_water_channel
            && let Some(target_id) = part.material_id.as_ref().filter(|id| !id.is_empty())
        {
            mat_node.material_id = Some(target_id.clone());
        }
        let mat_def = mat_node
            .material_id
            .as_deref()
            .and_then(|id| ctx.material_map.get(id).copied());
        let is_water_material =
            mat_def.is_some_and(|m| m.kind == digitaltwin_scene::TwinMaterialKind::Water);
        let (standard_material, water_spec) = if is_water_material {
            let spec = super::water::WaterUpgradeSpec::from_material_def(
                mat_def,
                &mat_node,
                digitaltwin_scene::TwinWaterKind::Lake,
                digitaltwin_scene::TwinWaterWaveKind::Gerstner,
                1.0,
                ctx.is_night,
            );
            let mut base_std = super::water::build_water_standard_material(&spec, ctx.binary_hub);
            base_std.alpha_mode = AlphaMode::Blend;
            base_std.depth_bias = (base_std.depth_bias + 1.0 + idx as f32 * 0.25).max(1.0);
            (base_std, Some(spec))
        } else {
            let tmp_handle = resolve_node_material(
                &MaterialResolveInput {
                    node: &mat_node,
                    material_map: ctx.material_map,
                    is_night: ctx.is_night,
                    weather_mods: ctx.weather_mods,
                    selected: ctx.selected,
                    hovered: ctx.hovered,
                    binary_hub: ctx.binary_hub,
                },
                ctx.materials,
            );
            let mut mat = ctx.materials.remove(&tmp_handle).unwrap_or_default();
            mat.alpha_mode = AlphaMode::Blend;
            mat.depth_bias = (mat.depth_bias + 1.0 + idx as f32 * 0.25).max(1.0);
            (mat, None)
        };

        parts.push(PendingMaterialBrushPart {
            mesh,
            y_offset,
            is_water_material,
            standard_material,
            water_spec,
        });
    }

    let union_center = if bounds_min.is_finite() && bounds_max.is_finite() {
        (bounds_min + bounds_max) * 0.5
    } else {
        Vec3::ZERO
    };
    let union_size = if bounds_min.is_finite() && bounds_max.is_finite() {
        (bounds_max - bounds_min).max(Vec3::new(0.5, 0.25, 0.5))
    } else {
        Vec3::new(0.5, 0.25, 0.5)
    };

    let scale = Vec3::new(
        if ctx.node.scale[0].is_finite() && ctx.node.scale[0].abs() > 1e-4 {
            ctx.node.scale[0]
        } else {
            1.0
        },
        if ctx.node.scale[1].is_finite() && ctx.node.scale[1].abs() > 1e-4 {
            ctx.node.scale[1]
        } else {
            1.0
        },
        if ctx.node.scale[2].is_finite() && ctx.node.scale[2].abs() > 1e-4 {
            ctx.node.scale[2]
        } else {
            1.0
        },
    );
    let mut local_transform = ctx.local_transform;
    local_transform.scale = scale;
    let extra_scale = if (ctx.local_transform.scale - Vec3::ONE).length_squared() < 1e-6 {
        scale
    } else {
        Vec3::ONE
    };
    let global_affine =
        ctx.world_transform.compute_affine() * bevy::math::Affine3A::from_scale(extra_scale);
    let visible = if ctx.node.visible {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    };

    let mut ecmd = ctx.commands.entity(entity);
    ecmd.insert((
        local_transform,
        visible,
        PendingMaterialBrushInPlaceUpdate {
            brush_radius: if brush_radius.is_finite() {
                brush_radius.abs().clamp(1.0, 100.0)
            } else {
                4.0
            },
            target_material_id: target_material_id.clone(),
            strokes: strokes.clone(),
            suppress_receive_shadows: !ctx.node.receive_shadows,
            parts,
        },
    ));
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    } else {
        ecmd.remove::<NotShadowReceiver>();
    }

    let brush_local_aabb = Aabb::from_min_max(
        union_center - union_size * 0.5,
        union_center + union_size * 0.5,
    );
    let mut brush_world_bounds = compute_world_bounds_from_aabb(&brush_local_aabb, global_affine);
    brush_world_bounds.size[0] = brush_world_bounds.size[0].max(0.5);
    brush_world_bounds.size[1] = brush_world_bounds.size[1].max(0.25);
    brush_world_bounds.size[2] = brush_world_bounds.size[2].max(0.5);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, brush_world_bounds);
    true
}

/// Applies queued [`PendingMaterialBrushInPlaceUpdate`] changes to existing `MaterialBrush`
/// entities in `PostUpdate` before water material upgrades and terrain conformation.
#[allow(clippy::type_complexity)]
pub fn apply_pending_material_brush_updates(
    mut commands: Commands,
    mut meshes: Option<ResMut<Assets<Mesh>>>,
    mut std_materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut brushes: Query<(
        Entity,
        &mut MaterialBrushRuntime,
        &PendingMaterialBrushInPlaceUpdate,
    )>,
    part_mats: Query<(
        Option<&MeshMaterial3d<StandardMaterial>>,
        Option<&MeshMaterial3d<super::water::WaterExtendedMaterial>>,
    )>,
) {
    let (Some(mesh_assets), Some(std_mats)) = (meshes.as_deref_mut(), std_materials.as_deref_mut())
    else {
        return;
    };

    for (root_entity, mut brush, pending) in &mut brushes {
        brush.brush_radius = pending.brush_radius;
        brush
            .target_material_id
            .clone_from(&pending.target_material_id);
        brush.strokes.clone_from(&pending.strokes);
        brush.conformed_signature = 0;

        let apply_part_material =
            |commands: &mut Commands<'_, '_>,
             std_mats: &mut Assets<StandardMaterial>,
             target_ent: Entity,
             part: &PendingMaterialBrushPart,
             has_std: Option<&MeshMaterial3d<StandardMaterial>>,
             has_ext: bool,
             suppress_receive_shadows: bool| {
                if suppress_receive_shadows {
                    commands.entity(target_ent).insert(NotShadowReceiver);
                } else {
                    commands.entity(target_ent).remove::<NotShadowReceiver>();
                }
                if part.is_water_material
                    && let Some(spec) = part.water_spec.as_ref()
                {
                    if has_ext {
                        commands.entity(target_ent).insert(
                            super::water::PendingWaterMaterialOnlyUpdate {
                                spec: spec.clone(),
                                base_standard: part.standard_material.clone(),
                            },
                        );
                    } else if let Some(std_h) = has_std {
                        if let Some(mut mat) = std_mats.get_mut(&std_h.0) {
                            *mat = part.standard_material.clone();
                        }
                        commands.entity(target_ent).insert(
                            super::water::PendingWaterMaterialOnlyUpdate {
                                spec: spec.clone(),
                                base_standard: part.standard_material.clone(),
                            },
                        );
                    } else {
                        let h = std_mats.add(part.standard_material.clone());
                        super::water::enqueue_water_standard_material(h.id(), spec.clone());
                        commands.entity(target_ent).insert(MeshMaterial3d(h));
                    }
                } else if has_ext {
                    let h = std_mats.add(part.standard_material.clone());
                    commands
                        .entity(target_ent)
                        .remove::<MeshMaterial3d<super::water::WaterExtendedMaterial>>()
                        .remove::<super::water::WaterAnimatedMaterial>()
                        .insert(MeshMaterial3d(h));
                } else if let Some(std_h) = has_std {
                    if let Some(mut mat) = std_mats.get_mut(&std_h.0) {
                        *mat = part.standard_material.clone();
                    }
                } else {
                    let h = std_mats.add(part.standard_material.clone());
                    commands.entity(target_ent).insert(MeshMaterial3d(h));
                }
            };

        if let Some(part0) = pending.parts.first() {
            if let Some(mut m) = mesh_assets.get_mut(&brush.mesh_handle) {
                *m = part0.mesh.clone();
            }
            let (has_std, has_ext) = part_mats
                .get(root_entity)
                .map_or((None, false), |(s, e)| (s, e.is_some()));
            apply_part_material(
                &mut commands,
                std_mats,
                root_entity,
                part0,
                has_std,
                has_ext,
                pending.suppress_receive_shadows,
            );
        }

        let new_extra = pending.parts.get(1..).unwrap_or(&[]);
        let shared_len = new_extra
            .len()
            .min(brush.extra_mesh_handles.len())
            .min(brush.extra_part_entities.len());
        for i in 0..shared_len {
            let part = &new_extra[i];
            let sub_ent = brush.extra_part_entities[i];
            let (ref mesh_h, ref mut y_off) = brush.extra_mesh_handles[i];
            *y_off = part.y_offset;
            if let Some(mut m) = mesh_assets.get_mut(mesh_h) {
                *m = part.mesh.clone();
            }
            let (has_std, has_ext) = part_mats
                .get(sub_ent)
                .map_or((None, false), |(s, e)| (s, e.is_some()));
            apply_part_material(
                &mut commands,
                std_mats,
                sub_ent,
                part,
                has_std,
                has_ext,
                pending.suppress_receive_shadows,
            );
        }

        while brush.extra_part_entities.len() > new_extra.len() {
            if let Some(old_ent) = brush.extra_part_entities.pop() {
                commands.entity(old_ent).despawn();
            }
        }
        brush.extra_mesh_handles.truncate(new_extra.len());

        for part in new_extra.iter().skip(shared_len) {
            let mesh_h = mesh_assets.add(part.mesh.clone());
            let std_h = std_mats.add(part.standard_material.clone());
            if part.is_water_material
                && let Some(spec) = part.water_spec.as_ref()
            {
                super::water::enqueue_water_standard_material(std_h.id(), spec.clone());
            }
            let mut sub_cmd = commands.spawn((
                Mesh3d(mesh_h.clone()),
                MeshMaterial3d(std_h),
                Transform::IDENTITY,
                Visibility::Inherited,
                RenderLayers::layer(brush.slot),
                NotShadowCaster,
                ChildOf(root_entity),
                TwinSceneEntity {
                    slot: brush.slot,
                    layer_id: brush.node_id.clone(),
                    is_root: false,
                },
            ));
            if pending.suppress_receive_shadows {
                sub_cmd.insert(NotShadowReceiver);
            }
            brush.extra_part_entities.push(sub_cmd.id());
            brush.extra_mesh_handles.push((mesh_h, part.y_offset));
        }

        commands
            .entity(root_entity)
            .remove::<PendingMaterialBrushInPlaceUpdate>();
    }
}

pub(crate) type AncestorTransformQuery<'w, 's> = Query<
    'w,
    's,
    (
        Option<&'static Transform>,
        Option<&'static GlobalTransform>,
        Option<&'static ChildOf>,
    ),
>;

#[allow(clippy::too_many_arguments)]
pub(crate) fn commit_built_terrain_mesh(
    commands: &mut Commands<'_, '_>,
    entity: Entity,
    slot: usize,
    node_id: &str,
    mesh_handle: &Handle<Mesh>,
    built: BuiltTerrainMesh,
    aabb_slot: Option<&mut Aabb>,
    world_affine: bevy::math::Affine3A,
    mesh_assets: &mut Assets<Mesh>,
    visual_registry: Option<&mut NodeVisualRegistry>,
    shading: Option<&mut SlotViewportShading>,
    ao_bake_cache: Option<&mut super::ao_bake::AoBakeCache>,
) -> bool {
    let Some(mut dst) = mesh_assets.get_mut(mesh_handle) else {
        return false;
    };
    let collider_opt = built
        .mesh
        .attribute(Mesh::ATTRIBUTE_POSITION)
        .and_then(|attr| match attr {
            VertexAttributeValues::Float32x3(pts) => TerrainHeightfieldCollider::from_positions(
                node_id.to_owned(),
                built.width,
                built.depth,
                built.subdivisions,
                pts,
                built.hole_cells,
                world_affine,
            ),
            _ => None,
        });
    *dst = built.mesh;
    if let Some(aabb) = aabb_slot {
        *aabb = built.aabb;
    } else {
        commands.entity(entity).try_insert(built.aabb);
    }
    if let Some(sh) = shading {
        sh.invalidate_wireframe_cache(mesh_handle.id());
    }
    if let Some(ao_cache) = ao_bake_cache {
        ao_cache.invalidate_slot(slot);
    }
    if let Some(reg) = visual_registry {
        reg.set_world_bounds(
            slot,
            node_id,
            compute_world_bounds_from_aabb(&built.aabb, world_affine),
        );
        if let Some(collider) = collider_opt {
            reg.set_terrain_collider(slot, collider);
        }
    }
    true
}

type PendingTerrainSurfaceQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static mut TerrainSurfaceRuntime,
        Option<&'static mut TerrainAsyncBuildTask>,
        Option<&'static mut Aabb>,
        Option<&'static Transform>,
        Option<&'static GlobalTransform>,
        Option<&'static ChildOf>,
    ),
>;

/// System parameters for [`resolve_pending_terrain_heightmaps`].
#[derive(SystemParam)]
pub struct TerrainResolveParams<'w, 's> {
    commands: Commands<'w, 's>,
    frame_count: Option<Res<'w, bevy::diagnostic::FrameCount>>,
    async_config: Option<Res<'w, TerrainAsyncConfig>>,
    budget_state: Option<ResMut<'w, TerrainFrameSliceBudgetState>>,
    binary_hub: Option<Res<'w, BinaryAssetHub>>,
    images: Option<Res<'w, Assets<Image>>>,
    meshes: Option<ResMut<'w, Assets<Mesh>>>,
    visual_registry: Option<ResMut<'w, NodeVisualRegistry>>,
    shading: Option<ResMut<'w, SlotViewportShading>>,
    ao_bake_cache: Option<ResMut<'w, super::ao_bake::AoBakeCache>>,
    ancestors: AncestorTransformQuery<'w, 's>,
    query: PendingTerrainSurfaceQuery<'w, 's>,
}

/// Drives non-blocking procedural high-resolution synthesis and deferred heightmap displacement
/// for [`TerrainSurfaceRuntime`] entities in `PostUpdate`.
///
/// # Panics
/// Panics only if an internal worker thread panicked while holding a background task mutex.
pub fn resolve_pending_terrain_heightmaps(mut params: TerrainResolveParams<'_, '_>) {
    let Some(mut mesh_assets) = params.meshes else {
        return;
    };
    let cfg = params.async_config.as_deref().copied().unwrap_or_default();

    let mut active_entities: Vec<Entity> = Vec::new();
    for (entity, mut terrain, task_opt, _, _, _, _) in &mut params.query {
        if terrain.applied {
            if task_opt.is_some() {
                params
                    .commands
                    .entity(entity)
                    .try_remove::<TerrainAsyncBuildTask>();
            }
            continue;
        }

        if let Some(url) = terrain.heightmap_url.as_deref()
            && let Some(hub) = params.binary_hub.as_deref()
        {
            terrain.heightmap_handle = hub.resolve_image(url, true);
        }

        let target_subs = terrain.subdivisions.clamp(1, 256);
        let expects_heightmap = terrain.heightmap_handle.is_some()
            || terrain.heightmap_url.is_some()
            || terrain.terrain_json_path.is_some();
        let heightmap_ready = terrain
            .heightmap_handle
            .as_ref()
            .and_then(|h| params.images.as_deref()?.get(h))
            .is_some_and(TerrainHeightmapSnapshot::is_image_ready)
            || terrain
                .terrain_json_path
                .as_deref()
                .and_then(|p| params.binary_hub.as_deref()?.get_json_blob(p))
                .is_some_and(|b| !b.is_empty());

        if !heightmap_ready && terrain.current_subdivisions >= target_subs {
            if !expects_heightmap {
                terrain.applied = true;
            }
            if task_opt.is_some() {
                params
                    .commands
                    .entity(entity)
                    .try_remove::<TerrainAsyncBuildTask>();
            }
            continue;
        }

        active_entities.push(entity);
    }

    if active_entities.is_empty() {
        return;
    }
    active_entities.sort_unstable();

    let frame_opt = params.frame_count.as_deref().map(|fc| fc.0);
    let (mut pass_remaining, start_cursor) = match params.budget_state.as_deref_mut() {
        Some(bs) => (
            bs.begin_pass(frame_opt, cfg.frame_slice_vertex_budget),
            bs.terrain_cursor(),
        ),
        None => (cfg.frame_slice_vertex_budget.max(1), 0),
    };
    let count = active_entities.len();
    let start = start_cursor % count;
    let mut sliced_steps = 0_usize;

    for offset in 0..count {
        let entity = active_entities[(start + offset) % count];
        let Ok((_, mut terrain, mut task_opt, mut aabb_opt, tf, gt, child_of)) =
            params.query.get_mut(entity)
        else {
            continue;
        };

        let target_subs = terrain.subdivisions.clamp(1, 256);
        let req_gen = terrain.rebuild_generation;
        let ready_image = terrain
            .heightmap_handle
            .as_ref()
            .and_then(|h| params.images.as_deref()?.get(h))
            .filter(|img| TerrainHeightmapSnapshot::is_image_ready(img));
        let ready_json_bytes = if ready_image.is_none() {
            terrain
                .terrain_json_path
                .as_deref()
                .and_then(|p| params.binary_hub.as_deref()?.get_json_blob(p))
                .filter(|b| !b.is_empty())
        } else {
            None
        };
        let needs_heightmap_task = task_opt.as_ref().is_none_or(|t| {
            t.stage() != TerrainBuildStage::HeightmapDisplaced || t.generation() != req_gen
        });
        let parsed_json_snapshot = if needs_heightmap_task && let Some(bytes) = ready_json_bytes {
            match TerrainHeightmapSnapshot::from_json_bytes(bytes) {
                Some(parsed) => Some(parsed),
                None => {
                    // Malformed JSON heightfield: drop invalid path once so we fall back cleanly
                    // to the base terrain mesh instead of re-parsing every frame forever.
                    terrain.terrain_json_path = None;
                    None
                }
            }
        } else {
            None
        };
        let has_ready_heightfield = ready_image.is_some()
            || parsed_json_snapshot.is_some()
            || (!needs_heightmap_task && ready_json_bytes.is_some());
        let expects_heightmap = terrain.heightmap_handle.is_some()
            || terrain.heightmap_url.is_some()
            || terrain.terrain_json_path.is_some();

        let rem_entities = count - offset;
        let share_for_slice = if pass_remaining == 0 {
            0
        } else {
            (pass_remaining / rem_entities).max(1)
        };
        let run_sync_in_place =
            terrain.prefer_sync_rebuild && target_subs <= MAX_SYNC_INTERACTIVE_TERRAIN_SUBDIVISIONS;
        let effective_cfg = if run_sync_in_place {
            TerrainAsyncConfig {
                frame_slice_vertex_budget: usize::MAX,
                mode: TerrainAsyncMode::FrameSliced,
            }
        } else {
            cfg
        };
        let effective_budget = if run_sync_in_place {
            usize::MAX
        } else {
            share_for_slice
        };

        if has_ready_heightfield {
            if needs_heightmap_task {
                let Some((snapshot, effective_scale)) = (if let Some(image) = ready_image {
                    TerrainHeightmapSnapshot::from_image(image).map(|s| (s, terrain.height_scale))
                } else {
                    parsed_json_snapshot.map(|(s, inferred)| {
                        let scale = if terrain.height_scale_override {
                            terrain.height_scale
                        } else {
                            inferred.unwrap_or(terrain.height_scale)
                        };
                        (s, scale)
                    })
                }) else {
                    continue;
                };
                let spec = TerrainMeshBuildSpec::new_procedural_terrain(
                    terrain.width,
                    terrain.height,
                    target_subs,
                    effective_scale,
                    Some(snapshot),
                    &terrain.flatten_zones,
                    &terrain.sculpt_stamps,
                    terrain.custom_layer_tints,
                )
                .with_flat_datum(terrain.flat_datum)
                .with_terrain_seed(terrain.terrain_seed)
                .with_sculpt_commands(terrain.sculpt_commands.clone())
                .with_layer_paint_stamps(terrain.layer_paint_stamps.clone())
                .with_layer_palette(terrain.layer_palette.clone())
                .with_layer_visibility(terrain.layer_visibility.clone())
                .with_thermal_erosion(terrain.thermal_erosion_iters);
                let mut new_task = TerrainAsyncBuildTask::spawn(
                    spec,
                    TerrainBuildStage::HeightmapDisplaced,
                    effective_cfg,
                )
                .with_generation(req_gen);
                let is_sliced = !new_task.is_background_threaded();
                let (used_verts, built_opt) = new_task.poll_with_budget(effective_budget);
                if !run_sync_in_place && is_sliced && used_verts > 0 {
                    pass_remaining = pass_remaining.saturating_sub(used_verts);
                    if let Some(bs) = params.budget_state.as_deref_mut() {
                        bs.consume(used_verts);
                    }
                    sliced_steps += 1;
                }
                if let Some(built) = built_opt {
                    let applied_subs = built.subdivisions;
                    let world_affine =
                        resolve_live_world_affine(entity, tf, gt, child_of, &params.ancestors);
                    if commit_built_terrain_mesh(
                        &mut params.commands,
                        entity,
                        terrain.slot,
                        &terrain.node_id,
                        &terrain.mesh_handle,
                        built,
                        aabb_opt.as_deref_mut(),
                        world_affine,
                        &mut mesh_assets,
                        params.visual_registry.as_deref_mut(),
                        params.shading.as_deref_mut(),
                        params.ao_bake_cache.as_deref_mut(),
                    ) {
                        terrain.current_subdivisions = applied_subs;
                        terrain.mesh_revision = terrain.mesh_revision.wrapping_add(1);
                        terrain.prefer_sync_rebuild = false;
                        terrain.applied = true;
                    }
                    if task_opt.is_some() {
                        params
                            .commands
                            .entity(entity)
                            .try_remove::<TerrainAsyncBuildTask>();
                    }
                } else if let Some(existing) = task_opt.as_mut() {
                    **existing = new_task;
                } else {
                    params.commands.entity(entity).try_insert(new_task);
                }
            } else if let Some(task) = task_opt.as_mut() {
                let is_sliced = !task.is_background_threaded();
                let (used_verts, built_opt) = task.poll_with_budget(effective_budget);
                if !run_sync_in_place && is_sliced && used_verts > 0 {
                    pass_remaining = pass_remaining.saturating_sub(used_verts);
                    if let Some(bs) = params.budget_state.as_deref_mut() {
                        bs.consume(used_verts);
                    }
                    sliced_steps += 1;
                }
                if let Some(built) = built_opt {
                    let applied_subs = built.subdivisions;
                    let world_affine =
                        resolve_live_world_affine(entity, tf, gt, child_of, &params.ancestors);
                    if commit_built_terrain_mesh(
                        &mut params.commands,
                        entity,
                        terrain.slot,
                        &terrain.node_id,
                        &terrain.mesh_handle,
                        built,
                        aabb_opt.as_deref_mut(),
                        world_affine,
                        &mut mesh_assets,
                        params.visual_registry.as_deref_mut(),
                        params.shading.as_deref_mut(),
                        params.ao_bake_cache.as_deref_mut(),
                    ) {
                        terrain.current_subdivisions = applied_subs;
                        terrain.mesh_revision = terrain.mesh_revision.wrapping_add(1);
                        terrain.prefer_sync_rebuild = false;
                        terrain.applied = true;
                    }
                    params
                        .commands
                        .entity(entity)
                        .try_remove::<TerrainAsyncBuildTask>();
                }
            }
            continue;
        }

        let needs_procedural_task = task_opt.as_ref().is_none_or(|t| {
            t.stage() != TerrainBuildStage::ProceduralHighRes || t.generation() != req_gen
        });
        if needs_procedural_task {
            let spec = TerrainMeshBuildSpec::new_procedural_terrain(
                terrain.width,
                terrain.height,
                target_subs,
                terrain.height_scale,
                None,
                &terrain.flatten_zones,
                &terrain.sculpt_stamps,
                terrain.custom_layer_tints,
            )
            .with_flat_datum(terrain.flat_datum)
            .with_terrain_seed(terrain.terrain_seed)
            .with_sculpt_commands(terrain.sculpt_commands.clone())
            .with_layer_paint_stamps(terrain.layer_paint_stamps.clone())
            .with_layer_palette(terrain.layer_palette.clone())
            .with_layer_visibility(terrain.layer_visibility.clone())
            .with_thermal_erosion(terrain.thermal_erosion_iters);
            let mut new_task = TerrainAsyncBuildTask::spawn(
                spec,
                TerrainBuildStage::ProceduralHighRes,
                effective_cfg,
            )
            .with_generation(req_gen);
            let is_sliced = !new_task.is_background_threaded();
            let (used_verts, built_opt) = new_task.poll_with_budget(effective_budget);
            if !run_sync_in_place && is_sliced && used_verts > 0 {
                pass_remaining = pass_remaining.saturating_sub(used_verts);
                if let Some(bs) = params.budget_state.as_deref_mut() {
                    bs.consume(used_verts);
                }
                sliced_steps += 1;
            }
            if let Some(built) = built_opt {
                let applied_subs = built.subdivisions;
                let world_affine =
                    resolve_live_world_affine(entity, tf, gt, child_of, &params.ancestors);
                if commit_built_terrain_mesh(
                    &mut params.commands,
                    entity,
                    terrain.slot,
                    &terrain.node_id,
                    &terrain.mesh_handle,
                    built,
                    aabb_opt.as_deref_mut(),
                    world_affine,
                    &mut mesh_assets,
                    params.visual_registry.as_deref_mut(),
                    params.shading.as_deref_mut(),
                    params.ao_bake_cache.as_deref_mut(),
                ) {
                    terrain.current_subdivisions = applied_subs;
                    terrain.mesh_revision = terrain.mesh_revision.wrapping_add(1);
                    if !expects_heightmap {
                        terrain.prefer_sync_rebuild = false;
                        terrain.applied = true;
                    }
                }
                if task_opt.is_some() {
                    params
                        .commands
                        .entity(entity)
                        .try_remove::<TerrainAsyncBuildTask>();
                }
            } else if let Some(existing) = task_opt.as_mut() {
                **existing = new_task;
            } else {
                params.commands.entity(entity).try_insert(new_task);
            }
        } else if let Some(task) = task_opt.as_mut() {
            let is_sliced = !task.is_background_threaded();
            let (used_verts, built_opt) = task.poll_with_budget(effective_budget);
            if !run_sync_in_place && is_sliced && used_verts > 0 {
                pass_remaining = pass_remaining.saturating_sub(used_verts);
                if let Some(bs) = params.budget_state.as_deref_mut() {
                    bs.consume(used_verts);
                }
                sliced_steps += 1;
            }
            if let Some(built) = built_opt {
                let applied_subs = built.subdivisions;
                let world_affine =
                    resolve_live_world_affine(entity, tf, gt, child_of, &params.ancestors);
                if commit_built_terrain_mesh(
                    &mut params.commands,
                    entity,
                    terrain.slot,
                    &terrain.node_id,
                    &terrain.mesh_handle,
                    built,
                    aabb_opt.as_deref_mut(),
                    world_affine,
                    &mut mesh_assets,
                    params.visual_registry.as_deref_mut(),
                    params.shading.as_deref_mut(),
                    params.ao_bake_cache.as_deref_mut(),
                ) {
                    terrain.current_subdivisions = applied_subs;
                    terrain.mesh_revision = terrain.mesh_revision.wrapping_add(1);
                    if !expects_heightmap {
                        terrain.prefer_sync_rebuild = false;
                        terrain.applied = true;
                    }
                }
                params
                    .commands
                    .entity(entity)
                    .try_remove::<TerrainAsyncBuildTask>();
            }
        }
    }

    if sliced_steps > 0
        && let Some(bs) = params.budget_state.as_deref_mut()
    {
        bs.advance_terrain_cursor(sliced_steps);
    }
}

type BrushTerrainQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static TerrainSurfaceRuntime,
        Option<&'static Transform>,
        Option<&'static GlobalTransform>,
        Option<&'static ChildOf>,
    ),
>;

type BrushGisTerrainQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static crate::gis::PendingGisTerrain,
        Option<&'static Transform>,
        Option<&'static GlobalTransform>,
        Option<&'static ChildOf>,
    ),
>;

type MaterialBrushConformQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static mut MaterialBrushRuntime,
        Option<&'static Transform>,
        Option<&'static GlobalTransform>,
        Option<&'static ChildOf>,
    ),
>;

/// Projects [`MaterialBrushRuntime`] splat vertices onto active [`TerrainSurfaceRuntime`] or
/// [`crate::gis::PendingGisTerrain`] heightfields in the same slot so `材质笔刷` and `截取地形`
/// conform smoothly to sloped hills and valleys without polygon clipping (including under parent
/// `TransformGroup` translation, scale, and rotation).
pub fn conform_material_brushes_to_terrain(
    meshes: Option<ResMut<Assets<Mesh>>>,
    terrains: BrushTerrainQuery<'_, '_>,
    gis_terrains: BrushGisTerrainQuery<'_, '_>,
    mut brushes: MaterialBrushConformQuery<'_, '_>,
    ancestors: AncestorTransformQuery<'_, '_>,
) {
    let Some(mut mesh_assets) = meshes else {
        return;
    };
    if terrains.is_empty() && gis_terrains.is_empty() {
        return;
    }

    for (brush_entity, mut brush, brush_tf, brush_gt, brush_child_of) in &mut brushes {
        let brush_affine =
            resolve_live_world_affine(brush_entity, brush_tf, brush_gt, brush_child_of, &ancestors);
        let brush_det = brush_affine.matrix3.determinant();
        if !brush_det.is_finite() || brush_det.abs() < 1e-18 {
            continue;
        }
        let mut sig: u64 = 1;
        let mut has_slot_terrain = false;
        for (t_ent, t, tf, gt, child_of) in &terrains {
            if t.slot == brush.slot {
                has_slot_terrain = true;
                let t_affine = resolve_live_world_affine(t_ent, tf, gt, child_of, &ancestors);
                sig = sig
                    .wrapping_mul(31)
                    .wrapping_add(t.mesh_revision)
                    .wrapping_add(u64::from(t.applied))
                    .wrapping_add(t.sculpt_stamps.len() as u64)
                    .wrapping_add(t.sculpt_commands.len() as u64);
                sig = hash_affine3a(sig, t_affine);
            }
        }
        for (gt_ent, gt_rt, tf, gt, child_of) in &gis_terrains {
            if gt_rt.slot == brush.slot && gt_rt.node_visible {
                has_slot_terrain = true;
                let t_affine = resolve_live_world_affine(gt_ent, tf, gt, child_of, &ancestors);
                sig = sig
                    .wrapping_mul(37)
                    .wrapping_add(gt_rt.mesh_revision)
                    .wrapping_add(u64::from(gt_rt.applied_heightmap));
                sig = hash_affine3a(sig, t_affine);
            }
        }
        if !has_slot_terrain {
            continue;
        }
        sig = hash_affine3a(sig, brush_affine);
        if brush.conformed_signature == sig {
            continue;
        }

        // Collect read-only position snapshots for terrains in `brush.slot` before mutating `brush.mesh_handle`.
        type TerrainSamplerSnapshot = (Vec<[f32; 3]>, bevy::math::Affine3A, f32, f32, u32);
        let mut samplers: Vec<TerrainSamplerSnapshot> = Vec::new();
        for (t_ent, t, tf, gt, child_of) in &terrains {
            if t.slot == brush.slot
                && let Some(m) = mesh_assets.get(&t.mesh_handle)
                && let Some(VertexAttributeValues::Float32x3(pts)) =
                    m.attribute(Mesh::ATTRIBUTE_POSITION)
            {
                let t_affine = resolve_live_world_affine(t_ent, tf, gt, child_of, &ancestors);
                samplers.push((
                    pts.clone(),
                    t_affine,
                    t.width,
                    t.height,
                    t.current_subdivisions,
                ));
            }
        }
        for (gt_ent, gt_rt, tf, gt, child_of) in &gis_terrains {
            if gt_rt.slot == brush.slot
                && gt_rt.node_visible
                && let Some(m) = mesh_assets.get(&gt_rt.mesh_handle)
                && let Some(VertexAttributeValues::Float32x3(pts)) =
                    m.attribute(Mesh::ATTRIBUTE_POSITION)
            {
                let t_affine = resolve_live_world_affine(gt_ent, tf, gt, child_of, &ancestors);
                samplers.push((
                    pts.clone(),
                    t_affine,
                    gt_rt.width,
                    gt_rt.depth,
                    gt_rt.current_subdivisions,
                ));
            }
        }
        if samplers.is_empty() {
            continue;
        }

        let sample_world_y = |wx: f32, wz: f32| -> Option<f32> {
            let mut best: Option<f32> = None;
            for (pts, t_affine, w, d, subs) in &samplers {
                if let Some(wy) =
                    sample_grid_positions_world_height_affine(pts, *t_affine, *w, *d, *subs, wx, wz)
                {
                    best = Some(best.map_or(wy, |b| b.max(wy)));
                }
            }
            best
        };

        let brush_inv = brush_affine.inverse();
        let vertical_only = brush_affine.matrix3.y_axis.x.abs() < 1e-6
            && brush_affine.matrix3.y_axis.z.abs() < 1e-6;
        let mut project_mesh = |mesh_handle: &Handle<Mesh>, extra_y_offset: f32| {
            let Some(mut b_mesh) = mesh_assets.get_mut(mesh_handle) else {
                return;
            };
            let mut any_projected = false;
            if let Some(VertexAttributeValues::Float32x3(positions)) =
                b_mesh.attribute_mut(Mesh::ATTRIBUTE_POSITION)
            {
                for pos in positions.iter_mut() {
                    let world_pt = brush_affine.transform_point3(Vec3::from_array(*pos));
                    if let Some(wy) = sample_world_y(world_pt.x, world_pt.z) {
                        let target_world =
                            Vec3::new(world_pt.x, wy + 0.06 + extra_y_offset, world_pt.z);
                        let local_pt = brush_inv.transform_point3(target_world);
                        if local_pt.is_finite() {
                            if vertical_only {
                                pos[1] = local_pt.y;
                            } else {
                                *pos = local_pt.to_array();
                            }
                            any_projected = true;
                        }
                    }
                }
            }
            if any_projected {
                b_mesh.compute_normals();
                let _ = b_mesh.generate_tangents();
            }
        };
        project_mesh(&brush.mesh_handle, 0.0);
        for (extra_handle, extra_y) in &brush.extra_mesh_handles {
            project_mesh(extra_handle, *extra_y);
        }
        brush.conformed_signature = sig;
    }
}

#[cfg(test)]
mod tests {
    use bevy::render::render_resource::{Extent3d, TextureDimension};

    use super::*;

    #[test]
    fn terrain_flatten_zone_flattens_interior_while_preserving_exterior() {
        let img = Image::new(
            Extent3d {
                width: 4,
                height: 4,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            vec![255; 4 * 4 * 4],
            TextureFormat::Rgba8Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );
        let zone = TwinTerrainFlattenZone {
            id: "pad".to_owned(),
            name: "pad".to_owned(),
            polygon: vec![
                [-5.0, 0.0, -5.0],
                [5.0, 0.0, -5.0],
                [5.0, 0.0, 5.0],
                [-5.0, 0.0, 5.0],
            ],
            height_offset: 2.5,
        };
        let mesh = build_terrain_mesh(40.0, 40.0, 16, Some(&img), 20.0, &[zone]);
        let Some(VertexAttributeValues::Float32x3(positions)) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("terrain mesh missing positions");
        };

        let center_v = positions
            .iter()
            .find(|p| p[0].abs() < 1.5 && p[2].abs() < 1.5)
            .expect("center vertex");
        assert!((center_v[1] - 2.5).abs() < 1e-4);

        let corner_v = positions
            .iter()
            .find(|p| p[0] > 15.0 && p[2] > 15.0)
            .expect("corner vertex");
        assert!((corner_v[1] - 20.0).abs() < 1e-4);
    }

    #[test]
    fn material_brush_computes_smooth_splat_weights_along_strokes() {
        let strokes = vec![TwinBrushStroke {
            points: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
            radius: 3.0,
            strength: 0.9,
        }];
        let on_line = evaluate_brush_splat_weight(5.0, 0.0, 2.0, &strokes);
        let edge = evaluate_brush_splat_weight(5.0, 1.5, 2.0, &strokes);
        let outside = evaluate_brush_splat_weight(5.0, 4.0, 2.0, &strokes);
        assert!((on_line - 0.9).abs() < 1e-4);
        assert!(edge > 0.1 && edge < on_line);
        assert!((outside).abs() < 1e-6);

        let (mesh, _, size) = build_material_brush_mesh(3.0, &strokes);
        assert!(mesh.count_vertices() > 100);
        assert!(size.x >= 15.0);
    }

    #[test]
    fn material_brush_mesh_handles_nan_radius_and_non_finite_strokes_safely() {
        let (mesh_empty, center_empty, size_empty) = build_material_brush_mesh(f32::NAN, &[]);
        assert!(center_empty.is_finite());
        assert!(size_empty.is_finite());
        let Some(VertexAttributeValues::Float32x3(pos_empty)) =
            mesh_empty.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        assert!(pos_empty.iter().all(|p| p.iter().all(|v| v.is_finite())));

        let bad_strokes = vec![TwinBrushStroke {
            points: vec![[f32::NAN, 1.0, 2.0], [3.0, f32::INFINITY, 4.0]],
            radius: f32::NAN,
            strength: f32::NAN,
        }];
        let (mesh_bad, center_bad, size_bad) = build_material_brush_mesh(f32::NAN, &bad_strokes);
        assert!(center_bad.is_finite());
        assert!(size_bad.is_finite());
        let Some(VertexAttributeValues::Float32x3(pos_bad)) =
            mesh_bad.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        assert!(pos_bad.iter().all(|p| p.iter().all(|v| v.is_finite())));
    }

    #[test]
    fn default_alpine_relief_keeps_center_clear_and_builds_mountains() {
        let mesh = build_terrain_mesh(1000.0, 1000.0, 64, None, 68.0, &[]);
        let Some(VertexAttributeValues::Float32x3(positions)) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("terrain mesh missing positions");
        };
        let Some(VertexAttributeValues::Float32x4(colors)) = mesh.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("terrain mesh missing vertex biome colors");
        };
        assert_eq!(positions.len(), colors.len());

        let origin = positions
            .iter()
            .find(|p| (p[0] * p[0] + p[2] * p[2]).sqrt() < 15.0)
            .expect("origin basin vertex");
        assert!(
            origin[1].abs() < 1e-4,
            "origin basin must stay clear for default camera"
        );

        let max_y = positions.iter().map(|p| p[1]).fold(0.0_f32, f32::max);
        assert!(
            max_y > 20.0,
            "expected alpine mountain relief, got max_y={max_y}"
        );
    }

    #[test]
    fn subtractive_erase_strokes_clear_material_brush_splat_and_allow_repaint() {
        let paint = TwinBrushStroke {
            points: vec![[-6.0, 0.0, 0.0], [6.0, 0.0, 0.0]],
            radius: 4.0,
            strength: 1.0,
        };
        let before_erase = evaluate_brush_splat_weight(0.0, 0.0, 4.0, std::slice::from_ref(&paint));
        assert!(before_erase > 0.95);

        let erase = TwinBrushStroke {
            points: vec![[-1.0, 0.0, 0.0], [1.0, 0.0, 0.0]],
            radius: 3.0,
            strength: -1.0,
        };
        let after_erase_center =
            evaluate_brush_splat_weight(0.0, 0.0, 4.0, &[paint.clone(), erase.clone()]);
        let after_erase_edge =
            evaluate_brush_splat_weight(5.0, 0.0, 4.0, &[paint.clone(), erase.clone()]);
        assert!(
            after_erase_center < 1e-4,
            "center under negative erase stroke must drop to 0, got {after_erase_center}"
        );
        assert!(
            after_erase_edge > 0.9,
            "un-erased region at x=5.0 must remain painted, got {after_erase_edge}"
        );

        let repaint = TwinBrushStroke {
            points: vec![[0.0, 0.0, 0.0]],
            radius: 2.0,
            strength: 0.75,
        };
        let after_repaint = evaluate_brush_splat_weight(0.0, 0.0, 4.0, &[paint, erase, repaint]);
        assert!((after_repaint - 0.75).abs() < 1e-3);
    }

    #[test]
    fn terrain_resolves_proxy_material_layer_grandchildren_and_spatial_flags() {
        use crate::registry::NodeVisualRegistry;
        use bevy::camera::visibility::{NoFrustumCulling, RenderLayers};
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinNodeKind, TwinPbrMaterialConfig,
            TwinSceneDocument,
        };
        use bevy::platform::collections::HashMap;

        let mut app = App::new();
        app.insert_resource(Assets::<Mesh>::default())
            .insert_resource(Assets::<StandardMaterial>::default())
            .insert_resource(NodeVisualRegistry::default());

        let mut terrain_node = TwinSceneNode {
            id: "terrain-1".to_owned(),
            name: "地形".to_owned(),
            kind: TwinNodeKind::Terrain,
            visible: true,
            material_id: Some("mat-default-proxy".to_owned()),
            frustum_check: true,
            payload: Some(TwinNodePayload::Terrain {
                width: 100.0,
                height: 100.0,
                subdivisions: 8,
                heightmap_url: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node
            .extra_props
            .insert("always-render".to_owned(), TwinPropValue::Bool(true));
        terrain_node
            .extra_props
            .insert("room".to_owned(), TwinPropValue::Bool(true));

        let mut proxy_node = TwinSceneNode {
            id: "proxy-1".to_owned(),
            name: "地形材质".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            parent_id: Some("terrain-1".to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        };
        proxy_node.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("pbr-material-proxy".to_owned()),
        );

        let mut grass_layer = TwinSceneNode {
            id: "grass-1".to_owned(),
            name: "草地".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            parent_id: Some("proxy-1".to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        };
        grass_layer.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("terrain-material-layer".to_owned()),
        );
        grass_layer.extra_props.insert(
            "proxyMaterialId".to_owned(),
            TwinPropValue::Str("mat-lib-red".to_owned()),
        );
        grass_layer.extra_props.insert(
            "texture-uvScale".to_owned(),
            TwinPropValue::FloatList(vec![3.0, 2.0]),
        );

        let mut default_proxy_mat = TwinMaterialDef {
            id: "mat-default-proxy".to_owned(),
            name: "地形材质".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_uv_scale: [10.0, 10.0],
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        default_proxy_mat.extra_props.insert(
            "isSurfaceProxyMaterial".to_owned(),
            TwinPropValue::Bool(true),
        );

        let lib_mat = TwinMaterialDef {
            id: "mat-lib-red".to_owned(),
            name: "红土库材质".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#ff0000".to_owned(),
                albedo_uv_scale: [2.0, 2.0],
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone(), proxy_node, grass_layer],
            materials: vec![default_proxy_mat.clone(), lib_mat.clone()],
            ..TwinSceneDocument::default()
        };
        let mut mat_map = HashMap::new();
        mat_map.insert(default_proxy_mat.id.as_str(), &default_proxy_mat);
        mat_map.insert(lib_mat.id.as_str(), &lib_mat);

        let world = app.world_mut();
        world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
            world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                    let mut commands = world.commands();
                    let mut ctx = NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &terrain_node,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        twin_doc: &doc,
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
                    assert_eq!(spawn_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                });
            });
        });
        world.flush();

        let entity = world
            .resource::<NodeVisualRegistry>()
            .get(0, "terrain-1")
            .and_then(|r| r.root_entity)
            .expect("terrain root entity");
        assert!(
            world.entity(entity).get::<NoFrustumCulling>().is_some(),
            "always-render must attach NoFrustumCulling on terrain"
        );
        assert!(
            world
                .entity(entity)
                .get::<crate::plotting::triggers::CameraEnterVolume>()
                .is_some(),
            "room on terrain must attach CameraEnterVolume"
        );
        assert!(
            world
                .entity(entity)
                .get::<crate::plotting::triggers::PlottingTriggerTarget>()
                .is_some_and(|t| t.frustum_enabled),
            "frustum_check on terrain must attach PlottingTriggerTarget"
        );
        let rt = world
            .entity(entity)
            .get::<TerrainSurfaceRuntime>()
            .expect("TerrainSurfaceRuntime");
        let (primary_rgb, _) = rt.custom_layer_tints.expect(
            "proxyMaterialId on terrain-material-layer grandchild must populate custom_layer_tints",
        );
        assert!(
            primary_rgb[0] > 0.8 && primary_rgb[1] < 0.05,
            "expected red linear tint from library material, got {primary_rgb:?}"
        );
        let mat_handle = world
            .entity(entity)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("terrain material")
            .0
            .clone();
        let std_mat = world
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handle)
            .expect("resolved terrain StandardMaterial");
        let uv_sx = std_mat.uv_transform.matrix2.x_axis.x;
        let uv_sy = std_mat.uv_transform.matrix2.y_axis.y;
        assert!(
            (uv_sx - 30.0).abs() < 1e-3 && (uv_sy - 20.0).abs() < 1e-3,
            "expected texture-uvScale [3,2] multiplied onto base [10,10] -> [30,20], got [{uv_sx}, {uv_sy}]"
        );
    }

    #[test]
    fn material_brush_water_channel_uses_water_material_with_builtin_bump() {
        use bevy::platform::collections::HashMap;

        use bevy::camera::visibility::RenderLayers;

        use crate::registry::NodeVisualRegistry;

        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());
        world.insert_resource(Assets::<Image>::default());
        world.insert_resource(NodeVisualRegistry::default());

        let mut hub = crate::asset_hub::BinaryAssetHub::default();
        world.resource_scope(|_, mut images: Mut<Assets<Image>>| {
            hub.ensure_builtin_textures(&mut images);
        });

        let water_mat = digitaltwin_scene::TwinMaterialDef {
            id: "mat-brush-water".to_owned(),
            name: "水体材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Water,
            water: Some(digitaltwin_scene::TwinWaterMaterialConfig {
                waveshape_type: digitaltwin_scene::TwinWaterWaveshape::NormalMap,
                bankside_foam_strength: 0.5,
                anim_speed: 0.2,
                ..digitaltwin_scene::TwinWaterMaterialConfig::default()
            }),
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig {
                normal_texture_url: Some(crate::asset_hub::BUILTIN_WATER_BUMP_URI.to_owned()),
                normal_strength: 1.0,
                ..digitaltwin_scene::TwinPbrMaterialConfig::default()
            }),
            ..digitaltwin_scene::TwinMaterialDef::default()
        };
        let grass_mat = digitaltwin_scene::TwinMaterialDef {
            id: "mat-brush-nonwater".to_owned(),
            name: "非水体材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Pbr,
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig {
                albedo_color: "#22aa44".to_owned(),
                ..digitaltwin_scene::TwinPbrMaterialConfig::default()
            }),
            ..digitaltwin_scene::TwinMaterialDef::default()
        };

        let mut water_extra = std::collections::BTreeMap::new();
        water_extra.insert(
            "activeBrushChannel".to_owned(),
            TwinPropValue::Str("water".to_owned()),
        );
        let brush_water_node = TwinSceneNode {
            id: "brush-water-1".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::MaterialBrush,
            material_id: Some("mat-brush-water".to_owned()),
            payload: Some(TwinNodePayload::MaterialBrush {
                brush_radius: 4.0,
                target_material_id: Some("mat-brush-nonwater".to_owned()),
                strokes: vec![],
            }),
            extra_props: water_extra,
            ..TwinSceneNode::default()
        };
        let brush_layer_node = TwinSceneNode {
            id: "brush-layer-1".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::MaterialBrush,
            material_id: Some("mat-brush-water".to_owned()),
            payload: Some(TwinNodePayload::MaterialBrush {
                brush_radius: 4.0,
                target_material_id: Some("mat-brush-nonwater".to_owned()),
                strokes: vec![],
            }),
            ..TwinSceneNode::default()
        };
        let doc = digitaltwin_scene::TwinSceneDocument {
            nodes: vec![brush_water_node.clone(), brush_layer_node.clone()],
            materials: vec![water_mat.clone(), grass_mat.clone()],
            ..digitaltwin_scene::TwinSceneDocument::default()
        };
        let mut mat_map = HashMap::new();
        mat_map.insert(water_mat.id.as_str(), &water_mat);
        mat_map.insert(grass_mat.id.as_str(), &grass_mat);

        for node in [&brush_water_node, &brush_layer_node] {
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                        let mut commands = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            is_night: false,
                            weather_mods: crate::env::SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            binary_hub: Some(&hub),
                            plot_scale: 1.0,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            visual_registry: &mut registry,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_material_brush_node(&mut ctx),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        }
        world.flush();

        let water_ent = world
            .resource::<NodeVisualRegistry>()
            .get(0, "brush-water-1")
            .and_then(|r| r.root_entity)
            .expect("water brush entity");
        let layer_ent = world
            .resource::<NodeVisualRegistry>()
            .get(0, "brush-layer-1")
            .and_then(|r| r.root_entity)
            .expect("layer brush entity");

        let water_h = world
            .entity(water_ent)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("water brush std mat")
            .0
            .clone();
        let layer_h = world
            .entity(layer_ent)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("layer brush std mat")
            .0
            .clone();

        let mut water_reg = crate::materials::water::WaterStandardMaterialRegistry::default();
        water_reg.drain_pending_matching(Some(world.resource::<Assets<StandardMaterial>>()));
        assert!(
            water_reg.contains(water_h.id()),
            "activeBrushChannel=water must resolve 水体材质 and enqueue GPU water upgrade"
        );
        assert!(
            !water_reg.contains(layer_h.id()),
            "default non-water channel must resolve 非水体材质 PBR instead of water"
        );
        let water_spec = water_reg.get(water_h.id()).expect("water spec");
        assert_eq!(
            water_spec.normal_texture_url.as_deref(),
            Some(crate::asset_hub::BUILTIN_WATER_BUMP_URI)
        );
    }

    #[test]
    fn material_brush_mixed_water_and_layer_strokes_spawn_distinct_materials_and_conform() {
        use bevy::platform::collections::HashMap;

        use bevy::camera::visibility::RenderLayers;

        use crate::registry::NodeVisualRegistry;

        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());
        world.insert_resource(Assets::<Image>::default());
        world.insert_resource(NodeVisualRegistry::default());

        let mut hub = crate::asset_hub::BinaryAssetHub::default();
        world.resource_scope(|_, mut images: Mut<Assets<Image>>| {
            hub.ensure_builtin_textures(&mut images);
        });

        let water_mat = digitaltwin_scene::TwinMaterialDef {
            id: "mat-brush-water".to_owned(),
            name: "水体材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Water,
            water: Some(digitaltwin_scene::TwinWaterMaterialConfig {
                waveshape_type: digitaltwin_scene::TwinWaterWaveshape::NormalMap,
                ..digitaltwin_scene::TwinWaterMaterialConfig::default()
            }),
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig {
                normal_texture_url: Some(crate::asset_hub::BUILTIN_WATER_BUMP_URI.to_owned()),
                normal_strength: 1.0,
                ..digitaltwin_scene::TwinPbrMaterialConfig::default()
            }),
            ..digitaltwin_scene::TwinMaterialDef::default()
        };
        let grass_mat = digitaltwin_scene::TwinMaterialDef {
            id: "mat-brush-nonwater".to_owned(),
            name: "非水体材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Pbr,
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig {
                albedo_color: "#22aa44".to_owned(),
                ..digitaltwin_scene::TwinPbrMaterialConfig::default()
            }),
            ..digitaltwin_scene::TwinMaterialDef::default()
        };

        let mut extra = std::collections::BTreeMap::new();
        extra.insert(
            "activeBrushChannel".to_owned(),
            TwinPropValue::Str("layer".to_owned()),
        );
        extra.insert(
            "strokeChannels".to_owned(),
            TwinPropValue::StrList(vec!["water".to_owned(), "layer".to_owned()]),
        );
        extra.insert(
            "strokeMaterialIds".to_owned(),
            TwinPropValue::StrList(vec![
                "mat-brush-water".to_owned(),
                "mat-brush-nonwater".to_owned(),
            ]),
        );
        let mixed_node = TwinSceneNode {
            id: "brush-mixed-1".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::MaterialBrush,
            material_id: Some("mat-brush-water".to_owned()),
            payload: Some(TwinNodePayload::MaterialBrush {
                brush_radius: 3.0,
                target_material_id: Some("mat-brush-nonwater".to_owned()),
                strokes: vec![
                    TwinBrushStroke {
                        points: vec![[-6.0, 0.0, -6.0], [-4.0, 0.0, -4.0]],
                        radius: 2.5,
                        strength: 1.0,
                    },
                    TwinBrushStroke {
                        points: vec![[6.0, 0.0, 6.0], [8.0, 0.0, 8.0]],
                        radius: 2.5,
                        strength: 1.0,
                    },
                ],
            }),
            extra_props: extra,
            ..TwinSceneNode::default()
        };
        let doc = digitaltwin_scene::TwinSceneDocument {
            nodes: vec![mixed_node.clone()],
            materials: vec![water_mat.clone(), grass_mat.clone()],
            ..digitaltwin_scene::TwinSceneDocument::default()
        };
        let mut mat_map = HashMap::new();
        mat_map.insert(water_mat.id.as_str(), &water_mat);
        mat_map.insert(grass_mat.id.as_str(), &grass_mat);

        world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
            world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                    let mut commands = world.commands();
                    let mut ctx = NodeSpawnContext {
                        slot: 0,
                        render_layer: RenderLayers::layer(0),
                        node: &mixed_node,
                        parent_entity: None,
                        local_transform: Transform::IDENTITY,
                        world_transform: Transform::IDENTITY,
                        twin_doc: &doc,
                        material_map: &mat_map,
                        is_night: false,
                        weather_mods: crate::env::SlotSurfaceModifiers::default(),
                        selected: false,
                        hovered: false,
                        binary_hub: Some(&hub),
                        plot_scale: 1.0,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        visual_registry: &mut registry,
                        fx_diagnostics: None,
                    };
                    assert_eq!(
                        spawn_material_brush_node(&mut ctx),
                        NodeSpawnOutcome::Handled
                    );
                });
            });
        });
        world.flush();

        let rec = world
            .resource::<NodeVisualRegistry>()
            .get(0, "brush-mixed-1")
            .expect("mixed brush record");
        let root_ent = rec.root_entity.expect("mixed brush root entity");
        assert_eq!(
            rec.material_handles.len(),
            2,
            "mixed water + layer strokes must register both water and PBR material handles"
        );
        let runtime = world
            .entity(root_ent)
            .get::<MaterialBrushRuntime>()
            .expect("MaterialBrushRuntime on root");
        assert_eq!(
            runtime.extra_mesh_handles.len(),
            1,
            "secondary channel sub-mesh must be tracked for terrain conformation"
        );

        let mut water_reg = crate::materials::water::WaterStandardMaterialRegistry::default();
        water_reg.drain_pending_matching(Some(world.resource::<Assets<StandardMaterial>>()));
        assert!(
            water_reg.contains(rec.material_handles[0].id()),
            "first partition (water stroke) must enqueue GPU water material upgrade"
        );
        assert!(
            !water_reg.contains(rec.material_handles[1].id()),
            "second partition (non-water grass stroke) must stay PBR rather than water"
        );
    }

    #[test]
    fn fast_grid_normals_and_tangents_match_mikktspace_and_handle_degenerate_inputs() {
        // 1. Degenerate & boundary inputs must never panic or emit non-finite values.
        let (empty_n, empty_t) = compute_grid_normals_and_tangents(&[], 0, 0, 0.0, 0.0);
        assert!(empty_n.is_empty() && empty_t.is_empty());
        let (single_n, single_t) =
            compute_grid_normals_and_tangents(&[[0.0, 4.0, 0.0]], 1, 1, f32::NAN, -5.0);
        assert_eq!(single_n, vec![[0.0, 1.0, 0.0]]);
        assert_eq!(single_t, vec![[1.0, 0.0, 0.0, 1.0]]);
        let (mismatch_n, mismatch_t) =
            compute_grid_normals_and_tangents(&[[0.0, 0.0, 0.0]; 3], 2, 2, 10.0, 10.0);
        assert_eq!(mismatch_n.len(), 3);
        assert_eq!(mismatch_t.len(), 3);

        // 2. Exact tilted planar ramp `y = 0.35 * x - 0.52 * z`: analytical grid normals & tangents
        // must match Bevy's `compute_normals()` + MikkTSpace `generate_tangents()` to < 1e-5.
        let segs = 16_usize;
        let cols = segs + 1;
        let width = 80.0_f32;
        let depth = 64.0_f32;
        let mut ramp_positions = Vec::with_capacity(cols * cols);
        let mut ramp_uvs = Vec::with_capacity(cols * cols);
        for r in 0..cols {
            let v = r as f32 / segs as f32;
            let z = (v - 0.5) * depth;
            for c in 0..cols {
                let u = c as f32 / segs as f32;
                let x = (u - 0.5) * width;
                ramp_positions.push([x, 0.35 * x - 0.52 * z, z]);
                ramp_uvs.push([u, v]);
            }
        }
        let mut indices = Vec::with_capacity(segs * segs * 6);
        for r in 0..segs {
            for c in 0..segs {
                let i0 = (r * cols + c) as u32;
                let i1 = i0 + 1;
                let i2 = ((r + 1) * cols + c) as u32;
                let i3 = i2 + 1;
                indices.extend_from_slice(&[i0, i2, i1, i1, i2, i3]);
            }
        }
        let (fast_n, fast_t) =
            compute_grid_normals_and_tangents(&ramp_positions, cols, cols, width, depth);
        let mut ref_mesh = Mesh::new(
            PrimitiveTopology::TriangleList,
            RenderAssetUsages::default(),
        );
        ref_mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, ramp_positions);
        ref_mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, ramp_uvs);
        ref_mesh.insert_indices(Indices::U32(indices));
        ref_mesh.compute_normals();
        ref_mesh
            .generate_tangents()
            .expect("reference MikkTSpace tangents");

        let Some(VertexAttributeValues::Float32x3(ref_n)) =
            ref_mesh.attribute(Mesh::ATTRIBUTE_NORMAL)
        else {
            panic!("missing reference normals");
        };
        let Some(VertexAttributeValues::Float32x4(ref_t)) =
            ref_mesh.attribute(Mesh::ATTRIBUTE_TANGENT)
        else {
            panic!("missing reference tangents");
        };
        for idx in 0..(cols * cols) {
            let fn_v = Vec3::from_array(fast_n[idx]);
            let rn_v = Vec3::from_array(ref_n[idx]);
            assert!(
                (fn_v - rn_v).length() < 1e-5,
                "planar normal mismatch at {idx}: fast={fn_v:?} vs ref={rn_v:?}"
            );
            let ft_v = Vec3::new(fast_t[idx][0], fast_t[idx][1], fast_t[idx][2]);
            let rt_v = Vec3::new(ref_t[idx][0], ref_t[idx][1], ref_t[idx][2]);
            assert!(
                (ft_v - rt_v).length() < 1e-4 && (fast_t[idx][3] - ref_t[idx][3]).abs() < 1e-5,
                "planar tangent mismatch at {idx}: fast={:?} vs ref={:?}",
                fast_t[idx],
                ref_t[idx]
            );
        }

        // 3. Curved alpine relief with sculpt stamp: check unit length and strict N ⊥ T orthonormality.
        let stamps = [TerrainSculptStamp {
            x: 35.0,
            z: -20.0,
            radius: 25.0,
            delta_y: 18.0,
            softness: 0.7,
            square: false,
        }];
        let curved =
            build_terrain_mesh_with_sculpt(400.0, 400.0, 48, None, 65.0, &[], &stamps, None);
        let (
            Some(VertexAttributeValues::Float32x3(c_n)),
            Some(VertexAttributeValues::Float32x4(c_t)),
        ) = (
            curved.attribute(Mesh::ATTRIBUTE_NORMAL),
            curved.attribute(Mesh::ATTRIBUTE_TANGENT),
        )
        else {
            panic!("missing curved normals/tangents");
        };
        for (n, t) in c_n.iter().zip(c_t.iter()) {
            let nv = Vec3::from_array(*n);
            let tv = Vec3::new(t[0], t[1], t[2]);
            assert!((nv.length() - 1.0).abs() < 1e-5 && nv.y > 0.0);
            assert!((tv.length() - 1.0).abs() < 1e-5);
            assert!(
                nv.dot(tv).abs() < 1e-5,
                "tangent must be orthogonal to normal"
            );
            assert!((t[3] - 1.0).abs() < 1e-6);
        }
    }

    #[test]
    fn frame_sliced_and_background_threaded_builds_are_bit_identical_to_synchronous() {
        let mut r16_bytes = Vec::with_capacity(8 * 8 * 2);
        for y in 0..8_u16 {
            for x in 0..8_u16 {
                let sample = ((x * 7 + y * 11) % 64) * 1024;
                r16_bytes.extend_from_slice(&sample.to_le_bytes());
            }
        }
        let img = Image::new(
            Extent3d {
                width: 8,
                height: 8,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            r16_bytes,
            TextureFormat::R16Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );
        let zones = vec![TwinTerrainFlattenZone {
            id: "pad-sync".to_owned(),
            name: "Pad".to_owned(),
            polygon: vec![
                [-12.0, 0.0, -8.0],
                [14.0, 0.0, -8.0],
                [14.0, 0.0, 10.0],
                [-12.0, 0.0, 10.0],
            ],
            height_offset: 7.25,
        }];
        let stamps = vec![
            TerrainSculptStamp {
                x: -24.0,
                z: 18.0,
                radius: 14.0,
                delta_y: 9.5,
                softness: 0.6,
                square: false,
            },
            TerrainSculptStamp {
                x: 22.0,
                z: -16.0,
                radius: 10.0,
                delta_y: -4.0,
                softness: 0.4,
                square: true,
            },
        ];
        let tints = Some(([0.18, 0.42, 0.12], Some([0.38, 0.30, 0.18])));

        let sync_mesh = build_terrain_mesh_with_sculpt(
            160.0,
            140.0,
            48,
            Some(&img),
            45.0,
            &zones,
            &stamps,
            tints,
        );

        let spec = TerrainMeshBuildSpec::new_procedural_terrain(
            160.0,
            140.0,
            48,
            45.0,
            TerrainHeightmapSnapshot::from_image(&img),
            &zones,
            &stamps,
            tints,
        );

        // Exercise wasm32-equivalent FrameSliced incremental stepping with tiny per-frame budget.
        let mut sliced_task = TerrainAsyncBuildTask::spawn(
            spec.clone(),
            TerrainBuildStage::HeightmapDisplaced,
            TerrainAsyncConfig {
                frame_slice_vertex_budget: 220,
                mode: TerrainAsyncMode::FrameSliced,
            },
        );
        assert!(!sliced_task.is_background_threaded());
        let mut slice_polls = 0_usize;
        let mut prev_progress = 0.0_f32;
        let sliced_built = loop {
            slice_polls += 1;
            if let Some(done) = sliced_task.poll() {
                break done;
            }
            let p = sliced_task.progress();
            assert!(
                p >= prev_progress && p > 0.0 && p < 1.0,
                "expected monotonic intermediate frame-slice progress, got {p} after {prev_progress}"
            );
            prev_progress = p;
            assert!(slice_polls < 200, "frame-sliced task failed to converge");
        };
        assert!(
            slice_polls >= 10,
            "expected multi-frame incremental slicing with budget=220, finished in {slice_polls} polls"
        );

        // Exercise native multi-threaded BackgroundThreads pool.
        let mut threaded_task = TerrainAsyncBuildTask::spawn(
            spec,
            TerrainBuildStage::HeightmapDisplaced,
            TerrainAsyncConfig {
                frame_slice_vertex_budget: 220,
                mode: TerrainAsyncMode::BackgroundThreads,
            },
        );
        #[cfg(not(target_arch = "wasm32"))]
        assert!(threaded_task.is_background_threaded());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let threaded_built = loop {
            if let Some(done) = threaded_task.poll() {
                break done;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "background terrain worker task timed out"
            );
            std::thread::sleep(std::time::Duration::from_millis(1));
        };

        for (label, candidate) in [
            ("frame_sliced", &sliced_built.mesh),
            ("background_threaded", &threaded_built.mesh),
        ] {
            assert_eq!(
                candidate.attribute(Mesh::ATTRIBUTE_POSITION),
                sync_mesh.attribute(Mesh::ATTRIBUTE_POSITION),
                "{label} positions diverged from synchronous build"
            );
            assert_eq!(
                candidate.attribute(Mesh::ATTRIBUTE_NORMAL),
                sync_mesh.attribute(Mesh::ATTRIBUTE_NORMAL),
                "{label} normals diverged from synchronous build"
            );
            assert_eq!(
                candidate.attribute(Mesh::ATTRIBUTE_TANGENT),
                sync_mesh.attribute(Mesh::ATTRIBUTE_TANGENT),
                "{label} tangents diverged from synchronous build"
            );
            assert_eq!(
                candidate.attribute(Mesh::ATTRIBUTE_UV_0),
                sync_mesh.attribute(Mesh::ATTRIBUTE_UV_0),
                "{label} uv0 diverged from synchronous build"
            );
            assert_eq!(
                candidate.attribute(Mesh::ATTRIBUTE_UV_1),
                sync_mesh.attribute(Mesh::ATTRIBUTE_UV_1),
                "{label} uv1 diverged from synchronous build"
            );
            assert_eq!(
                candidate.attribute(Mesh::ATTRIBUTE_COLOR),
                sync_mesh.attribute(Mesh::ATTRIBUTE_COLOR),
                "{label} biome colors diverged from synchronous build"
            );
            assert_eq!(
                candidate.indices(),
                sync_mesh.indices(),
                "{label} indices diverged from synchronous build"
            );
        }
    }

    #[test]
    fn ecs_progressive_preview_upgrades_and_supersedes_with_late_heightmap_and_reconforms_brush() {
        use bevy::platform::collections::HashMap;

        use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument, TwinViewportShading};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SlotViewportShading>();
        app.add_systems(
            PostUpdate,
            crate::shading::sync_viewport_shading.after(crate::materials::MaterialUpgradeSystems),
        );
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 450,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Wireframe);

        let hub = BinaryAssetHub::with_dir(Dir::default());
        app.insert_resource(hub);

        let mut terrain_node = TwinSceneNode {
            id: "trn-async-1".to_owned(),
            kind: TwinNodeKind::Terrain,
            payload: Some(TwinNodePayload::Terrain {
                width: 120.0,
                height: 120.0,
                subdivisions: 64,
                heightmap_url: Some("dem/late_hill.png".to_owned()),
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node
            .extra_props
            .insert("heightScale".to_owned(), TwinPropValue::Float(50.0));

        let brush_node = TwinSceneNode {
            id: "brush-conform-1".to_owned(),
            kind: TwinNodeKind::MaterialBrush,
            payload: Some(TwinNodePayload::MaterialBrush {
                brush_radius: 4.0,
                target_material_id: None,
                strokes: vec![TwinBrushStroke {
                    points: vec![[-2.0, 0.0, 0.0], [2.0, 0.0, 0.0]],
                    radius: 3.0,
                    strength: 1.0,
                }],
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone(), brush_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        for node in [&terrain_node, &brush_node] {
            app.world_mut()
                .resource_scope(|world, hub_res: Mut<BinaryAssetHub>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                world.resource_scope(
                                    |world, mut registry: Mut<NodeVisualRegistry>| {
                                        let mut commands = world.commands();
                                        let mut ctx = NodeSpawnContext {
                                            slot: 0,
                                            render_layer: RenderLayers::layer(0),
                                            node,
                                            parent_entity: None,
                                            local_transform: Transform::IDENTITY,
                                            world_transform: Transform::IDENTITY,
                                            twin_doc: &doc,
                                            material_map: &mat_map,
                                            is_night: false,
                                            weather_mods: crate::env::SlotSurfaceModifiers::default(
                                            ),
                                            selected: false,
                                            hovered: false,
                                            binary_hub: Some(&hub_res),
                                            plot_scale: 1.0,
                                            commands: &mut commands,
                                            meshes: &mut meshes,
                                            materials: &mut materials,
                                            visual_registry: &mut registry,
                                            fx_diagnostics: None,
                                        };
                                        let out = if node.kind == TwinNodeKind::Terrain {
                                            spawn_terrain_node(&mut ctx)
                                        } else {
                                            spawn_material_brush_node(&mut ctx)
                                        };
                                        assert_eq!(out, NodeSpawnOutcome::Handled);
                                    },
                                );
                            },
                        );
                    });
                });
        }
        app.world_mut().flush();

        let trn_entity = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "trn-async-1")
            .and_then(|r| r.root_entity)
            .expect("terrain entity");
        let brush_entity = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "brush-conform-1")
            .and_then(|r| r.root_entity)
            .expect("brush entity");

        // Frame 0: instant 16x16 coarse preview mesh (289 vertices) without blocking main thread.
        {
            let rt = app
                .world()
                .entity(trn_entity)
                .get::<TerrainSurfaceRuntime>()
                .expect("runtime");
            assert_eq!(
                rt.current_subdivisions,
                DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS
            );
            assert!(!rt.applied);
            let preview_mesh = app
                .world()
                .resource::<Assets<Mesh>>()
                .get(&rt.mesh_handle)
                .expect("preview mesh");
            assert_eq!(
                preview_mesh.count_vertices(),
                ((DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS + 1)
                    * (DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS + 1)) as usize
            );
        }

        // Tick 1: starts incremental ProceduralHighRes task while heightmap is still absent.
        app.update();
        {
            let task = app
                .world()
                .entity(trn_entity)
                .get::<TerrainAsyncBuildTask>()
                .expect("in-flight procedural task");
            assert_eq!(task.stage(), TerrainBuildStage::ProceduralHighRes);
            assert!(task.progress() > 0.0 && task.progress() < 1.0);
        }

        // Now ingest late RGBA heightmap (all white = normalized 1.0 -> elevation 50.0m) mid-build!
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                let mut pending_rgba = HashMap::new();
                pending_rgba.insert(
                    "dem/late_hill.png".to_owned(),
                    (4, 4, vec![255_u8; 4 * 4 * 4]),
                );
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });

        // Next tick must supersede the procedural task with HeightmapDisplaced.
        app.update();
        {
            let task = app
                .world()
                .entity(trn_entity)
                .get::<TerrainAsyncBuildTask>()
                .expect("superseded heightmap task");
            assert_eq!(task.stage(), TerrainBuildStage::HeightmapDisplaced);
        }

        // Step incremental frames until the 64x64 heightmap mesh finishes.
        let mut frames = 0_usize;
        while !app
            .world()
            .entity(trn_entity)
            .get::<TerrainSurfaceRuntime>()
            .expect("runtime")
            .applied
        {
            frames += 1;
            assert!(
                frames < 60,
                "heightmap frame-sliced upgrade did not complete"
            );
            app.update();
        }
        assert!(
            frames >= 3,
            "expected multi-frame sliced completion, took {frames}"
        );
        // Run one extra PostUpdate so wireframe & brush conformation see the final revision if needed.
        app.update();

        assert!(
            app.world()
                .entity(trn_entity)
                .get::<TerrainAsyncBuildTask>()
                .is_none(),
            "completed terrain entity must remove TerrainAsyncBuildTask"
        );
        let rt = app
            .world()
            .entity(trn_entity)
            .get::<TerrainSurfaceRuntime>()
            .expect("runtime");
        assert_eq!(rt.current_subdivisions, 64);
        assert!(rt.mesh_revision >= 2);
        let final_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&rt.mesh_handle)
            .expect("final terrain mesh");
        assert_eq!(final_mesh.count_vertices(), 65 * 65);
        let Some(VertexAttributeValues::Float32x3(pts)) =
            final_mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing final terrain positions");
        };
        assert!(
            (pts[0][1] - 50.0).abs() < 1e-3,
            "expected heightmap elevation 50.0m, got {}",
            pts[0][1]
        );

        // Verify wireframe override mesh in SlotViewportShading also upgraded to 65*65 vertices!
        let wire_mesh_handle = app
            .world()
            .entity(trn_entity)
            .get::<Mesh3d>()
            .expect("wireframe mesh3d");
        let wire_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&wire_mesh_handle.0)
            .expect("wireframe edge mesh");
        assert_eq!(wire_mesh.primitive_topology(), PrimitiveTopology::LineList);
        assert_eq!(wire_mesh.count_vertices(), 65 * 65);

        // Verify MaterialBrushRuntime automatically re-conformed onto the 50.0m displaced heightfield!
        let brush_rt = app
            .world()
            .entity(brush_entity)
            .get::<MaterialBrushRuntime>()
            .expect("brush runtime");
        let brush_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&brush_rt.mesh_handle)
            .expect("brush mesh");
        let Some(VertexAttributeValues::Float32x3(b_pts)) =
            brush_mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing brush positions");
        };
        assert!(
            b_pts.iter().all(|p| p[1] > 49.5),
            "material brush must re-conform onto upgraded 50m heightmap terrain"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn dropping_in_flight_background_tasks_cancels_cleanly_while_parallel_tasks_complete() {
        let mut kept_tasks = Vec::new();
        for i in 0..6_u32 {
            let spec = TerrainMeshBuildSpec::new_procedural_terrain(
                400.0,
                400.0,
                192,
                75.0 + i as f32 * 5.0,
                None,
                &[],
                &[],
                None,
            );
            let task = TerrainAsyncBuildTask::spawn(
                spec,
                TerrainBuildStage::ProceduralHighRes,
                TerrainAsyncConfig {
                    frame_slice_vertex_budget: 2048,
                    mode: TerrainAsyncMode::BackgroundThreads,
                },
            );
            assert!(task.is_background_threaded());
            if i % 2 == 0 {
                // Immediately drop half the heavy tasks to exercise AtomicBool cancellation on worker threads.
                drop(task);
            } else {
                kept_tasks.push(task);
            }
        }

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        for mut task in kept_tasks {
            let built = loop {
                if let Some(done) = task.poll() {
                    break done;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "parallel background terrain task timed out"
                );
                std::thread::sleep(std::time::Duration::from_millis(1));
            };
            assert_eq!(built.mesh.count_vertices(), 193 * 193);
            assert!(built.aabb.center.is_finite() && built.aabb.half_extents.is_finite());
        }
    }

    #[test]
    fn non_finite_sculpt_stamps_and_truncated_heightmaps_never_emit_nan_geometry() {
        let mut nan_r32_bytes = Vec::with_capacity(4 * 4 * 4);
        for i in 0..16 {
            let val = if i % 2 == 0 { f32::NAN } else { f32::INFINITY };
            nan_r32_bytes.extend_from_slice(&val.to_le_bytes());
        }
        let mut malformed_r32 = Image::new(
            Extent3d {
                width: 4,
                height: 4,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            nan_r32_bytes,
            TextureFormat::R32Float,
            RenderAssetUsages::MAIN_WORLD,
        );
        // Simulate truncated decoded byte payload shorter than 4*4*4 bytes while preserving NaN first pixel.
        if let Some(buf) = malformed_r32.data.as_mut() {
            buf.truncate(5);
        }
        let bad_zones = vec![TwinTerrainFlattenZone {
            id: "nan-zone".to_owned(),
            name: "NaN".to_owned(),
            polygon: vec![[f64::NAN, 0.0, 0.0], [5.0, 0.0, 0.0], [5.0, 0.0, 5.0]],
            height_offset: f64::INFINITY,
        }];
        let bad_stamps = vec![
            TerrainSculptStamp {
                x: f32::NAN,
                z: 0.0,
                radius: f32::INFINITY,
                delta_y: f32::NAN,
                softness: f32::NAN,
                square: false,
            },
            TerrainSculptStamp {
                x: 0.0,
                z: 0.0,
                radius: -10.0,
                delta_y: 5.0,
                softness: -1.0,
                square: true,
            },
        ];

        let spec = TerrainMeshBuildSpec::new_procedural_terrain(
            f32::NAN,
            f32::NEG_INFINITY,
            0, // clamps to 1
            f32::NAN,
            TerrainHeightmapSnapshot::from_image(&malformed_r32),
            &bad_zones,
            &bad_stamps,
            None,
        );
        let built = TerrainMeshBuildStepper::new(spec).build_blocking();
        assert_eq!(built.mesh.count_vertices(), 4);
        assert!(built.aabb.center.is_finite() && built.aabb.half_extents.is_finite());

        let Some(VertexAttributeValues::Float32x3(pos)) =
            built.mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        let Some(VertexAttributeValues::Float32x3(nrm)) =
            built.mesh.attribute(Mesh::ATTRIBUTE_NORMAL)
        else {
            panic!("missing normals");
        };
        let Some(VertexAttributeValues::Float32x4(tan)) =
            built.mesh.attribute(Mesh::ATTRIBUTE_TANGENT)
        else {
            panic!("missing tangents");
        };
        assert!(pos.iter().all(|p| p.iter().all(|v| v.is_finite())));
        assert!(nrm.iter().all(|n| n.iter().all(|v| v.is_finite())));
        assert!(tan.iter().all(|t| t.iter().all(|v| v.is_finite())));
    }

    #[test]
    fn shallow_water_bed_recaptures_on_async_terrain_upgrade_and_in_place_dirty_rebuild() {
        use bevy::platform::collections::HashMap;

        use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        use crate::materials::shallow_water::{ShallowWaterSimState, spawn_shallow_water_node};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 800,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.insert_resource(BinaryAssetHub::with_dir(Dir::default()));

        let mut terrain_node = TwinSceneNode {
            id: "trn-bed-1".to_owned(),
            kind: TwinNodeKind::Terrain,
            payload: Some(TwinNodePayload::Terrain {
                width: 80.0,
                height: 80.0,
                subdivisions: 48,
                heightmap_url: Some("dem/bed.png".to_owned()),
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node
            .extra_props
            .insert("heightScale".to_owned(), TwinPropValue::Float(4.0));

        let sw_node = TwinSceneNode {
            id: "sw-bed-1".to_owned(),
            kind: TwinNodeKind::ShallowWater,
            payload: Some(TwinNodePayload::ShallowWater {
                sim_width: 16.0,
                sim_length: 16.0,
                precision: 2.0,
                update_speed: 1.0,
                running: false,
                refraction_color: "#1b6b84".to_owned(),
                scatter_color: "#0e4d64".to_owned(),
                max_transparent_depth: 6.0,
                foam_enabled: false,
                outflow_points: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone(), sw_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        for node in [&terrain_node, &sw_node] {
            app.world_mut()
                .resource_scope(|world, hub_res: Mut<BinaryAssetHub>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                world.resource_scope(
                                    |world, mut registry: Mut<NodeVisualRegistry>| {
                                        let mut commands = world.commands();
                                        let mut ctx = NodeSpawnContext {
                                            slot: 0,
                                            render_layer: RenderLayers::layer(0),
                                            node,
                                            parent_entity: None,
                                            local_transform: Transform::IDENTITY,
                                            world_transform: Transform::IDENTITY,
                                            twin_doc: &doc,
                                            material_map: &mat_map,
                                            is_night: false,
                                            weather_mods: crate::env::SlotSurfaceModifiers::default(
                                            ),
                                            selected: false,
                                            hovered: false,
                                            binary_hub: Some(&hub_res),
                                            plot_scale: 1.0,
                                            commands: &mut commands,
                                            meshes: &mut meshes,
                                            materials: &mut materials,
                                            visual_registry: &mut registry,
                                            fx_diagnostics: None,
                                        };
                                        let out = if node.kind == TwinNodeKind::Terrain {
                                            spawn_terrain_node(&mut ctx)
                                        } else {
                                            spawn_shallow_water_node(&mut ctx)
                                        };
                                        assert_eq!(out, NodeSpawnOutcome::Handled);
                                    },
                                );
                            },
                        );
                    });
                });
        }
        app.world_mut().flush();

        let trn_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "trn-bed-1")
            .and_then(|r| r.root_entity)
            .expect("terrain entity");
        let sw_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "sw-bed-1")
            .and_then(|r| r.root_entity)
            .expect("shallow water entity");

        // Initial tick: ShallowWater captures flat y=0 origin basin while DEM is still absent.
        app.update();
        {
            let sw = app
                .world()
                .entity(sw_ent)
                .get::<ShallowWaterSimState>()
                .expect("sim");
            let center_bed = sw.bed_height[(sw.nz / 2) * sw.nx + (sw.nx / 2)];
            assert!(
                center_bed.abs() < 0.05,
                "expected ~0.0m center bed before DEM arrives, got {center_bed}"
            );
        }

        // Ingest DEM heightmap (all 255 -> 1.0 * 4.0 = 4.0m) and run frames until async upgrade finishes.
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                let mut pending_rgba = HashMap::new();
                pending_rgba.insert("dem/bed.png".to_owned(), (4, 4, vec![255_u8; 4 * 4 * 4]));
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });
        for _ in 0..20 {
            app.update();
            if app
                .world()
                .entity(trn_ent)
                .get::<TerrainSurfaceRuntime>()
                .expect("rt")
                .applied
            {
                break;
            }
        }
        app.update();

        {
            let sw = app
                .world()
                .entity(sw_ent)
                .get::<ShallowWaterSimState>()
                .expect("sim");
            let center_bed = sw.bed_height[(sw.nz / 2) * sw.nx + (sw.nx / 2)];
            assert!(
                (center_bed - 4.0).abs() < 0.05,
                "ShallowWaterSimState must recapture upgraded 4.0m async terrain bed, got {center_bed}"
            );
        }

        // Now mutate `height_scale` + `mark_dirty_for_rebuild()` in-place and verify non-blocking rebuild!
        {
            let mut entity_mut = app.world_mut().entity_mut(trn_ent);
            let mut rt = entity_mut.get_mut::<TerrainSurfaceRuntime>().expect("rt");
            rt.height_scale = 2.5;
            rt.mark_dirty_for_rebuild();
        }
        for _ in 0..20 {
            app.update();
            if app
                .world()
                .entity(trn_ent)
                .get::<TerrainSurfaceRuntime>()
                .expect("rt")
                .applied
            {
                break;
            }
        }
        app.update();
        {
            let sw = app
                .world()
                .entity(sw_ent)
                .get::<ShallowWaterSimState>()
                .expect("sim");
            let center_bed = sw.bed_height[(sw.nz / 2) * sw.nx + (sw.nx / 2)];
            assert!(
                (center_bed - 2.5).abs() < 0.05,
                "expected 2.5m bed after in-place dirty async rebuild, got {center_bed}"
            );
        }
    }

    #[test]
    fn mid_flight_dirty_rebuild_supersedes_stale_task_and_preserves_translated_world_bounds() {
        use bevy::platform::collections::HashMap;

        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 250,
            mode: TerrainAsyncMode::FrameSliced,
        });

        let terrain_node = TwinSceneNode {
            id: "trn-midflight".to_owned(),
            kind: TwinNodeKind::Terrain,
            position: [150.0, 10.0, -80.0],
            scale: [2.0, 1.0, 2.0],
            payload: Some(TwinNodePayload::Terrain {
                width: 100.0,
                height: 100.0,
                subdivisions: 64,
                heightmap_url: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        let spawn_tf = Transform::from_xyz(150.0, 10.0, -80.0);

        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                        let mut commands = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &terrain_node,
                            parent_entity: None,
                            local_transform: spawn_tf,
                            world_transform: spawn_tf,
                            twin_doc: &doc,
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
                        assert_eq!(spawn_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                    });
                });
            });
        app.world_mut().flush();

        let trn_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "trn-midflight")
            .and_then(|r| r.root_entity)
            .expect("terrain entity");

        // Advance 2 frames so ProceduralHighRes task is partially built (0 < progress < 1).
        app.update();
        app.update();
        {
            let task = app
                .world()
                .entity(trn_ent)
                .get::<TerrainAsyncBuildTask>()
                .expect("in-flight procedural task");
            assert_eq!(task.generation(), 0);
            assert!(
                task.progress() > 0.0 && task.progress() < 1.0,
                "expected mid-flight progress, got {}",
                task.progress()
            );
        }

        // Mutate sculpt_stamps WHILE the generation-0 task is mid-flight!
        {
            let mut emut = app.world_mut().entity_mut(trn_ent);
            let mut rt = emut.get_mut::<TerrainSurfaceRuntime>().expect("rt");
            rt.sculpt_stamps.push(TerrainSculptStamp {
                x: 0.0,
                z: 0.0,
                radius: 20.0,
                delta_y: 33.0,
                softness: 0.2,
                square: false,
            });
            rt.mark_dirty_for_rebuild();
            assert_eq!(rt.rebuild_generation, 1);
        }

        // Next update MUST discard the stale generation-0 task and spawn generation-1!
        app.update();
        {
            let task = app
                .world()
                .entity(trn_ent)
                .get::<TerrainAsyncBuildTask>()
                .expect("superseded generation-1 task");
            assert_eq!(task.generation(), 1);
        }

        let mut steps = 0_usize;
        while !app
            .world()
            .entity(trn_ent)
            .get::<TerrainSurfaceRuntime>()
            .expect("rt")
            .applied
        {
            steps += 1;
            assert!(steps < 80, "superseded generation-1 task timed out");
            app.update();
        }

        // Center vertex must have the +33.0m sculpt peak (not the 0.0m stale generation-0 basin).
        let rt = app
            .world()
            .entity(trn_ent)
            .get::<TerrainSurfaceRuntime>()
            .expect("rt");
        let mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&rt.mesh_handle)
            .expect("mesh");
        let Some(VertexAttributeValues::Float32x3(pts)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        let center_pt = pts
            .iter()
            .find(|p| p[0].abs() < 1e-4 && p[2].abs() < 1e-4)
            .expect("origin vertex");
        assert!(
            (center_pt[1] - 33.0).abs() < 0.05,
            "expected +33.0m sculpt stamp from generation-1, got {}",
            center_pt[1]
        );

        // NodeWorldBounds must reflect translated (150, _, -80) and scaled (200x200) world transform!
        let bounds = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "trn-midflight")
            .and_then(|r| r.world_bounds)
            .expect("world bounds");
        assert!((bounds.center[0] - 150.0).abs() < 0.1);
        assert!((bounds.center[2] - (-80.0)).abs() < 0.1);
        assert!((bounds.size[0] - 200.0).abs() < 0.1);
        assert!((bounds.size[2] - 200.0).abs() < 0.1);
    }

    #[test]
    fn extreme_finite_slopes_and_bgra_rgba16_heightmaps_remain_normalized_and_accurate() {
        // Extreme finite f32 height jump (1e25) must not overflow dy_dx^2 to inf / zero-length normal.
        let extreme_grid = [
            [0.0, 0.0, 0.0],
            [1.0, 1.0e25, 0.0],
            [0.0, 0.0, 1.0],
            [1.0, 1.0e25, 1.0],
        ];
        let (n, t) = compute_grid_normal_and_tangent_at(&extreme_grid, 2, 2, 1.0, 1.0, 0, 0);
        let nv = Vec3::from_array(n);
        let tv = Vec3::new(t[0], t[1], t[2]);
        assert!(nv.is_finite() && (nv.length() - 1.0).abs() < 1e-5);
        assert!(tv.is_finite() && (tv.length() - 1.0).abs() < 1e-5);

        // Bgra8Unorm pure red pixel ([B=0, G=0, R=255, A=255]) -> luminance 0.299.
        let bgra_red = Image::new(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            [0_u8, 0, 255, 255].repeat(4),
            TextureFormat::Bgra8Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );
        let snap_bgra = TerrainHeightmapSnapshot::from_image(&bgra_red).expect("bgra snapshot");
        assert!((snap_bgra.sample_normalized(0.5, 0.5) - 0.299).abs() < 1e-4);

        // Rgba16Unorm pure green pixel ([R=0, G=65535, B=0, A=65535]) -> luminance 0.587.
        let mut px16 = Vec::new();
        for ch in [0_u16, 65535, 0, 65535] {
            px16.extend_from_slice(&ch.to_le_bytes());
        }
        let rgba16_green = Image::new(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            px16.repeat(4),
            TextureFormat::Rgba16Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );
        let snap_16 = TerrainHeightmapSnapshot::from_image(&rgba16_green).expect("rgba16 snapshot");
        assert!((snap_16.sample_normalized(0.5, 0.5) - 0.587).abs() < 1e-4);
    }

    #[test]
    fn multi_entity_frame_sliced_budget_caps_total_per_frame_vertices_and_prevents_starvation() {
        use bevy::platform::collections::HashMap;

        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        use crate::gis::{GisPlugin, PendingGisTerrain, terrain_gis::spawn_gis_terrain_node};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        // Global frame budget = 650 vertices/frame (10 rows of 65 vertices across ALL 12 entities combined).
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 650,
            mode: TerrainAsyncMode::FrameSliced,
        });

        let mut nodes = Vec::new();
        for i in 0..6_usize {
            nodes.push(TwinSceneNode {
                id: format!("trn-batch-{i}"),
                kind: TwinNodeKind::Terrain,
                payload: Some(TwinNodePayload::Terrain {
                    width: 120.0,
                    height: 120.0,
                    subdivisions: 64,
                    heightmap_url: None,
                    flatten_zones: Vec::new(),
                }),
                ..TwinSceneNode::default()
            });
        }
        for i in 0..6_usize {
            let mut gis = TwinSceneNode {
                id: format!("gis-batch-{i}"),
                kind: TwinNodeKind::GisTerrain,
                scale: [160.0, 20.0, 160.0],
                payload: Some(TwinNodePayload::GisTerrain {
                    provider: TwinGisTerrainProvider::CesiumTerrain,
                    preset_id: None,
                    url: None,
                    asset_id: None,
                    flatten_zones: Vec::new(),
                }),
                ..TwinSceneNode::default()
            };
            gis.extra_props
                .insert("subdivisions".to_owned(), TwinPropValue::Int(64));
            nodes.push(gis);
        }

        let doc = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        for node in &nodes {
            app.world_mut()
                .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                    world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                        world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                            let mut commands = world.commands();
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                twin_doc: &doc,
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
                            let out = if node.kind == TwinNodeKind::Terrain {
                                spawn_terrain_node(&mut ctx)
                            } else {
                                spawn_gis_terrain_node(&mut ctx)
                            };
                            assert_eq!(out, NodeSpawnOutcome::Handled);
                        });
                    });
                });
        }
        app.world_mut().flush();

        let mut proc_entities = Vec::new();
        let mut gis_entities = Vec::new();
        for i in 0..6_usize {
            proc_entities.push(
                app.world()
                    .resource::<NodeVisualRegistry>()
                    .get(0, &format!("trn-batch-{i}"))
                    .and_then(|r| r.root_entity)
                    .expect("proc entity"),
            );
            gis_entities.push(
                app.world()
                    .resource::<NodeVisualRegistry>()
                    .get(0, &format!("gis-batch-{i}"))
                    .and_then(|r| r.root_entity)
                    .expect("gis entity"),
            );
        }

        // Each 64x64 mesh has 65*2 = 130 total phase rows * 65 cols = 8,450 vertex ops.
        // 12 meshes = 101,400 total vertex ops. With a global 650-vertex/frame budget (~10-12 rows/frame),
        // no single frame may jump by ~12 * 650 = 7,800 vertex ops!
        let total_ops_per_mesh = 130.0 * 65.0;
        let snapshot_total_ops = |world: &World| -> f32 {
            let mut sum = 0.0_f32;
            for &e in &proc_entities {
                let rt = world.entity(e).get::<TerrainSurfaceRuntime>().expect("rt");
                let p = if rt.applied {
                    1.0
                } else {
                    world
                        .entity(e)
                        .get::<TerrainAsyncBuildTask>()
                        .map_or(0.0, TerrainAsyncBuildTask::progress)
                };
                sum += p * total_ops_per_mesh;
            }
            for &e in &gis_entities {
                let rt = world.entity(e).get::<PendingGisTerrain>().expect("gis rt");
                let p = if rt.current_subdivisions >= 64 {
                    1.0
                } else {
                    world
                        .entity(e)
                        .get::<TerrainAsyncBuildTask>()
                        .map_or(0.0, TerrainAsyncBuildTask::progress)
                };
                sum += p * total_ops_per_mesh;
            }
            sum
        };

        let mut prev_ops = 0.0_f32;
        let mut frames = 0_usize;
        loop {
            frames += 1;
            assert!(
                frames < 260,
                "12 simultaneous frame-sliced terrains timed out"
            );
            app.update();
            let cur_ops = snapshot_total_ops(app.world());
            let frame_delta = cur_ops - prev_ops;
            // Strict global cap: 650 budget + at most small 1-row rounding per active sub-pass (< 1,500),
            // far below the old unbudgeted 12 * 650 = 7,800 per-frame spike.
            assert!(
                frame_delta <= 1_600.0,
                "frame {frames} exceeded global frame-slice budget: delta={frame_delta} vertex ops"
            );
            prev_ops = cur_ops;

            let all_done = proc_entities.iter().all(|&e| {
                app.world()
                    .entity(e)
                    .get::<TerrainSurfaceRuntime>()
                    .expect("rt")
                    .applied
            }) && gis_entities.iter().all(|&e| {
                app.world()
                    .entity(e)
                    .get::<PendingGisTerrain>()
                    .expect("gis")
                    .current_subdivisions
                    == 64
            });
            if all_done {
                break;
            }
        }
        assert!(
            frames >= 80,
            "expected global budget=650 across 101,400 vertex ops to span >=80 frames, finished in {frames}"
        );
    }

    #[test]
    fn parented_transform_group_conforms_brush_recaptures_shallow_water_and_tracks_group_moves() {
        use bevy::platform::collections::HashMap;

        use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        use crate::materials::shallow_water::{ShallowWaterSimState, spawn_shallow_water_node};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 16_384,
            mode: TerrainAsyncMode::FrameSliced,
        });

        let mut hub = BinaryAssetHub::with_dir(Dir::default());
        app.world_mut()
            .resource_scope(|_, mut images: Mut<Assets<Image>>| {
                let mut pending_rgba = HashMap::new();
                // Uniform white heightmap -> local y = 1.0 * heightScale (10.0m) = 10.0m.
                pending_rgba.insert(
                    "dem/group_plateau.png".to_owned(),
                    (4, 4, vec![255_u8; 4 * 4 * 4]),
                );
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });
        app.insert_resource(hub);

        // Parent TransformGroup translated to (240, 12, -160), rotated 90 deg around Y, scaled (2.0, 1.5, 2.0).
        // Local terrain width=100, depth=40 -> rotated 90 deg & scaled 2x -> world X span=80, world Z span=200,
        // world plateau Y = 12.0 + 1.5 * 10.0 = 27.0m!
        let group_tf = Transform {
            translation: Vec3::new(240.0, 12.0, -160.0),
            rotation: Quat::from_rotation_y(std::f32::consts::FRAC_PI_2),
            scale: Vec3::new(2.0, 1.5, 2.0),
        };
        let group_ent = app
            .world_mut()
            .spawn((group_tf, GlobalTransform::from(group_tf)))
            .id();

        let mut terrain_node = TwinSceneNode {
            id: "trn-grouped".to_owned(),
            kind: TwinNodeKind::Terrain,
            parent_id: Some("grp-1".to_owned()),
            payload: Some(TwinNodePayload::Terrain {
                width: 100.0,
                height: 40.0,
                subdivisions: 24,
                heightmap_url: Some("dem/group_plateau.png".to_owned()),
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node
            .extra_props
            .insert("heightScale".to_owned(), TwinPropValue::Float(10.0));

        // Parented MaterialBrush (local IDENTITY -> sits at group center (240, _, -160)).
        let parented_brush_node = TwinSceneNode {
            id: "brush-grouped".to_owned(),
            kind: TwinNodeKind::MaterialBrush,
            parent_id: Some("grp-1".to_owned()),
            payload: Some(TwinNodePayload::MaterialBrush {
                brush_radius: 3.0,
                target_material_id: None,
                strokes: vec![TwinBrushStroke {
                    points: vec![[-2.0, 0.0, 0.0], [2.0, 0.0, 0.0]],
                    radius: 2.5,
                    strength: 1.0,
                }],
            }),
            ..TwinSceneNode::default()
        };

        // Root ShallowWater positioned in world space at (240, 25.0, -160) above the parented terrain!
        let root_sw_tf = Transform::from_xyz(240.0, 25.0, -160.0);
        let sw_node = TwinSceneNode {
            id: "sw-over-grouped".to_owned(),
            kind: TwinNodeKind::ShallowWater,
            position: [240.0, 25.0, -160.0],
            payload: Some(TwinNodePayload::ShallowWater {
                sim_width: 16.0,
                sim_length: 16.0,
                precision: 2.0,
                update_speed: 1.0,
                running: false,
                refraction_color: "#1b6b84".to_owned(),
                scatter_color: "#0e4d64".to_owned(),
                max_transparent_depth: 10.0,
                foam_enabled: false,
                outflow_points: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![
                terrain_node.clone(),
                parented_brush_node.clone(),
                sw_node.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        for (node, parent_opt, local_tf, world_tf) in [
            (
                &terrain_node,
                Some(group_ent),
                Transform::IDENTITY,
                group_tf,
            ),
            (
                &parented_brush_node,
                Some(group_ent),
                Transform::IDENTITY,
                group_tf,
            ),
            (&sw_node, None, root_sw_tf, root_sw_tf),
        ] {
            app.world_mut()
                .resource_scope(|world, hub_res: Mut<BinaryAssetHub>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                world.resource_scope(
                                    |world, mut registry: Mut<NodeVisualRegistry>| {
                                        let mut commands = world.commands();
                                        let mut ctx = NodeSpawnContext {
                                            slot: 0,
                                            render_layer: RenderLayers::layer(0),
                                            node,
                                            parent_entity: parent_opt,
                                            local_transform: local_tf,
                                            world_transform: world_tf,
                                            twin_doc: &doc,
                                            material_map: &mat_map,
                                            is_night: false,
                                            weather_mods: crate::env::SlotSurfaceModifiers::default(
                                            ),
                                            selected: false,
                                            hovered: false,
                                            binary_hub: Some(&hub_res),
                                            plot_scale: 1.0,
                                            commands: &mut commands,
                                            meshes: &mut meshes,
                                            materials: &mut materials,
                                            visual_registry: &mut registry,
                                            fx_diagnostics: None,
                                        };
                                        let out = match node.kind {
                                            TwinNodeKind::Terrain => spawn_terrain_node(&mut ctx),
                                            TwinNodeKind::MaterialBrush => {
                                                spawn_material_brush_node(&mut ctx)
                                            }
                                            TwinNodeKind::ShallowWater => {
                                                spawn_shallow_water_node(&mut ctx)
                                            }
                                            _ => unreachable!(),
                                        };
                                        assert_eq!(out, NodeSpawnOutcome::Handled);
                                    },
                                );
                            },
                        );
                    });
                });
        }
        app.world_mut().flush();

        app.update();
        app.update();

        // 1. NodeWorldBounds on rotated+scaled+translated parented terrain:
        // local 100x40 rotated 90 deg & scaled 2x -> world size X = 80, world size Z = 200!
        let bounds = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "trn-grouped")
            .and_then(|r| r.world_bounds)
            .expect("grouped terrain bounds");
        assert!((bounds.center[0] - 240.0).abs() < 0.1);
        assert!((bounds.center[2] - (-160.0)).abs() < 0.1);
        assert!(
            (bounds.size[0] - 80.0).abs() < 0.2 && (bounds.size[2] - 200.0).abs() < 0.2,
            "90-deg yaw + 2x parent scale must swap 100x40 -> 80x200 world bounds, got {:?}",
            bounds.size
        );

        // 2. Parented MaterialBrush local Y must conform to local terrain Y=10 (+ 0.06 / 1.5 = ~10.04).
        let brush_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "brush-grouped")
            .and_then(|r| r.root_entity)
            .expect("brush entity");
        let brush_handle = app
            .world()
            .entity(brush_ent)
            .get::<MaterialBrushRuntime>()
            .expect("brush rt")
            .mesh_handle
            .clone();
        {
            let b_mesh = app
                .world()
                .resource::<Assets<Mesh>>()
                .get(&brush_handle)
                .expect("brush mesh");
            let Some(VertexAttributeValues::Float32x3(pts)) =
                b_mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            else {
                panic!("missing brush positions");
            };
            assert!(
                pts.iter().all(|p| (p[1] - 10.04).abs() < 0.05),
                "parented brush local Y must conform to local plateau 10.04, got {}",
                pts[0][1]
            );
        }

        // 3. Root ShallowWater at world Y=25.0 over world plateau Y=27.0m must capture bed_height = 2.0m!
        let sw_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "sw-over-grouped")
            .and_then(|r| r.root_entity)
            .expect("sw entity");
        {
            let sw = app
                .world()
                .entity(sw_ent)
                .get::<ShallowWaterSimState>()
                .expect("sw");
            let center_bed = sw.bed_height[(sw.nz / 2) * sw.nx + (sw.nx / 2)];
            assert!(
                (center_bed - 2.0).abs() < 0.05,
                "expected 27.0m - 25.0m = 2.0m bed height from parented terrain, got {center_bed}"
            );
        }

        // 4. Move parent TransformGroup Y from 12.0 -> 14.0 IN PLACE (no TransformPlugin propagation!).
        // World plateau rises from 27.0m -> 29.0m, so root ShallowWater bed_height must immediately recapture 4.0m!
        app.world_mut()
            .entity_mut(group_ent)
            .get_mut::<Transform>()
            .expect("group tf")
            .translation
            .y = 14.0;
        app.update();
        {
            let sw = app
                .world()
                .entity(sw_ent)
                .get::<ShallowWaterSimState>()
                .expect("sw");
            let center_bed = sw.bed_height[(sw.nz / 2) * sw.nx + (sw.nx / 2)];
            assert!(
                (center_bed - 4.0).abs() < 0.05,
                "expected 29.0m - 25.0m = 4.0m bed height after in-place parent TransformGroup move, got {center_bed}"
            );
        }
    }

    #[test]
    fn ao_bake_cache_invalidates_and_rebakes_when_async_terrain_heightmap_upgrades_aabb() {
        use bevy::platform::collections::HashMap;

        use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        use crate::materials::{AoBakeCache, AoRegionRegistry};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 8_192,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.insert_resource(BinaryAssetHub::with_dir(Dir::default()));

        let mut ao_node = TwinSceneNode {
            id: "ao-trn-1".to_owned(),
            position: [0.0, 5.0, 0.0],
            ..TwinSceneNode::default()
        };
        ao_node.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("ao-region".to_owned()),
        );
        ao_node
            .extra_props
            .insert("size".to_owned(), TwinPropValue::Vec3([60.0, 30.0, 60.0]));
        ao_node
            .extra_props
            .insert("radius".to_owned(), TwinPropValue::Float(6.0));
        ao_node
            .extra_props
            .insert("intensity".to_owned(), TwinPropValue::Float(1.0));
        ao_node
            .extra_props
            .insert("lastBakedAt".to_owned(), TwinPropValue::Int(100));
        app.world_mut()
            .resource_mut::<AoRegionRegistry>()
            .sync_slot_from_scene(0, &[], &[ao_node]);

        let mut terrain_node = TwinSceneNode {
            id: "trn-ao-occluder".to_owned(),
            kind: TwinNodeKind::Terrain,
            payload: Some(TwinNodePayload::Terrain {
                width: 12.0,
                height: 12.0,
                subdivisions: 24,
                heightmap_url: Some("dem/ao_spire.png".to_owned()),
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node
            .extra_props
            .insert("heightScale".to_owned(), TwinPropValue::Float(14.0));
        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        app.world_mut()
            .resource_scope(|world, hub_res: Mut<BinaryAssetHub>| {
                world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                    world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                        world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                            let mut commands = world.commands();
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node: &terrain_node,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                twin_doc: &doc,
                                material_map: &mat_map,
                                is_night: false,
                                weather_mods: crate::env::SlotSurfaceModifiers::default(),
                                selected: false,
                                hovered: false,
                                binary_hub: Some(&hub_res),
                                plot_scale: 1.0,
                                commands: &mut commands,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                visual_registry: &mut registry,
                                fx_diagnostics: None,
                            };
                            assert_eq!(spawn_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                        });
                    });
                });
            });
        app.world_mut().flush();

        // Frame 1: flat procedural basin (width=12 < flat_inner -> y=0 everywhere) bakes initial AO texture.
        app.update();
        let initial_ao_image = app
            .world()
            .resource::<AoBakeCache>()
            .get(0, "ao-trn-1")
            .expect("initial AO bake entry")
            .image
            .id();

        // Late heightmap arrives (all 255 -> 14.0m tall central block) WITHOUT changing `bake_stamp`!
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                let mut pending_rgba = HashMap::new();
                pending_rgba.insert(
                    "dem/ao_spire.png".to_owned(),
                    (4, 4, vec![255_u8; 4 * 4 * 4]),
                );
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });
        app.update();
        app.update();

        let rebaked_handle = app
            .world()
            .resource::<AoBakeCache>()
            .get(0, "ao-trn-1")
            .expect("rebaked AO entry")
            .image
            .clone();
        assert_ne!(
            rebaked_handle.id(),
            initial_ao_image,
            "AoBakeCache must invalidate and re-bake when async terrain heightmap upgrades Aabb"
        );
        let rebaked_bytes = app
            .world()
            .resource::<Assets<Image>>()
            .get(&rebaked_handle)
            .and_then(|img| img.data.as_ref())
            .expect("rebaked AO bytes");
        assert!(
            rebaked_bytes.iter().any(|&b| b < 250),
            "re-baked AO texture must include ambient occlusion shadow around the upgraded 14m terrain spire"
        );
    }

    #[test]
    fn heightmap_formats_rg8_rg16_f16_f32_lazy_stepper_and_set_heightmap_url_work() {
        use bevy::platform::collections::HashMap;

        use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        // 1. Lazy phase allocation: constructing a 256x256 stepper allocates 0 vertex buffers upfront!
        let lazy_spec = TerrainMeshBuildSpec::new_procedural_terrain(
            200.0,
            200.0,
            256,
            40.0,
            None,
            &[],
            &[],
            None,
        );
        let mut lazy_stepper = TerrainMeshBuildStepper::new(lazy_spec);
        assert_eq!(lazy_stepper.positions.capacity(), 0);
        assert_eq!(lazy_stepper.normals.capacity(), 0);
        let (used, finished) = lazy_stepper.step_vertices_counted(257);
        assert_eq!(used, 257);
        assert!(!finished);
        assert_eq!(lazy_stepper.positions.capacity(), 257 * 257);
        assert_eq!(
            lazy_stepper.normals.capacity(),
            0,
            "shading buffers must stay unallocated during height synthesis phase"
        );

        // 2. Rg16Unorm (16-bit Grayscale+Alpha PNG): gray=0x8000 (low byte 0x00!), alpha=0xFFFF -> ~0.5000076.
        let mut rg16_px = Vec::new();
        rg16_px.extend_from_slice(&0x8000_u16.to_le_bytes());
        rg16_px.extend_from_slice(&0xFFFF_u16.to_le_bytes());
        let rg16_img = Image::new(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            rg16_px.repeat(4),
            TextureFormat::Rg16Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );
        let snap_rg16 = TerrainHeightmapSnapshot::from_image(&rg16_img).expect("rg16");
        assert!((snap_rg16.sample_normalized(0.5, 0.5) - (32768.0 / 65535.0)).abs() < 1e-4);
        assert!(
            snap_rg16
                .sample_normalized(f32::NAN, f32::INFINITY)
                .is_finite()
        );

        // 3. Rg8Unorm (8-bit Grayscale+Alpha): gray=128, alpha=255 -> 128/255.
        let rg8_img = Image::new(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            [128_u8, 255].repeat(4),
            TextureFormat::Rg8Unorm,
            RenderAssetUsages::MAIN_WORLD,
        );
        let snap_rg8 = TerrainHeightmapSnapshot::from_image(&rg8_img).expect("rg8");
        assert!((snap_rg8.sample_normalized(0.5, 0.5) - (128.0 / 255.0)).abs() < 1e-4);

        // 4. R16Float (0.5 in IEEE-754 f16 = 0x3800) and Rgba32Float ([0.0, 1.0, 0.0, 1.0] -> 0.587).
        let r16f_img = Image::new(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            0x3800_u16.to_le_bytes().repeat(4),
            TextureFormat::R16Float,
            RenderAssetUsages::MAIN_WORLD,
        );
        let snap_r16f = TerrainHeightmapSnapshot::from_image(&r16f_img).expect("r16f");
        assert!((snap_r16f.sample_normalized(0.5, 0.5) - 0.5).abs() < 1e-4);

        let mut rgba32f_px = Vec::new();
        for ch in [0.0_f32, 1.0, 0.0, 1.0] {
            rgba32f_px.extend_from_slice(&ch.to_le_bytes());
        }
        let rgba32f_img = Image::new(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            rgba32f_px.repeat(4),
            TextureFormat::Rgba32Float,
            RenderAssetUsages::MAIN_WORLD,
        );
        let snap_rgba32f = TerrainHeightmapSnapshot::from_image(&rgba32f_img).expect("rgba32f");
        assert!((snap_rgba32f.sample_normalized(0.5, 0.5) - 0.587).abs() < 1e-4);

        // 5. In-place `set_heightmap_url` switches from `dem/first.png` (255 -> 20m) to `dem/second.png` (0 -> 0m).
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::materials::MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 8_192,
            mode: TerrainAsyncMode::FrameSliced,
        });
        let mut hub = BinaryAssetHub::with_dir(Dir::default());
        app.world_mut()
            .resource_scope(|_, mut images: Mut<Assets<Image>>| {
                let mut pending_rgba = HashMap::new();
                pending_rgba.insert("dem/first.png".to_owned(), (2, 2, vec![255_u8; 16]));
                pending_rgba.insert("dem/second.png".to_owned(), (2, 2, vec![0_u8; 16]));
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });
        app.insert_resource(hub);

        let mut terrain_node = TwinSceneNode {
            id: "trn-url-swap".to_owned(),
            kind: TwinNodeKind::Terrain,
            payload: Some(TwinNodePayload::Terrain {
                width: 40.0,
                height: 40.0,
                subdivisions: 8,
                heightmap_url: Some("dem/first.png".to_owned()),
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node
            .extra_props
            .insert("heightScale".to_owned(), TwinPropValue::Float(20.0));
        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        app.world_mut()
            .resource_scope(|world, hub_res: Mut<BinaryAssetHub>| {
                world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                    world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                        world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                            let mut commands = world.commands();
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node: &terrain_node,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                twin_doc: &doc,
                                material_map: &mat_map,
                                is_night: false,
                                weather_mods: crate::env::SlotSurfaceModifiers::default(),
                                selected: false,
                                hovered: false,
                                binary_hub: Some(&hub_res),
                                plot_scale: 1.0,
                                commands: &mut commands,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                visual_registry: &mut registry,
                                fx_diagnostics: None,
                            };
                            assert_eq!(spawn_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                        });
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        let ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "trn-url-swap")
            .and_then(|r| r.root_entity)
            .expect("entity");
        app.world_mut()
            .entity_mut(ent)
            .get_mut::<TerrainSurfaceRuntime>()
            .expect("rt")
            .set_heightmap_url(Some("dem/second.png".to_owned()));
        app.update();

        let mesh_h = app
            .world()
            .entity(ent)
            .get::<TerrainSurfaceRuntime>()
            .expect("rt")
            .mesh_handle
            .clone();
        let mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&mesh_h)
            .expect("mesh");
        let Some(VertexAttributeValues::Float32x3(pts)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        assert!(
            pts.iter().all(|p| p[1].abs() < 1e-4),
            "swapping heightmap_url to dem/second.png must rebuild to 0.0m, got {}",
            pts[0][1]
        );
    }

    #[test]
    fn flat_datum_terrain_sculpt_erosion_and_layer_paint_are_deterministic_and_accurate() {
        let sculpt = vec![TerrainSculptStamp {
            x: 0.0,
            z: 0.0,
            radius: 30.0,
            delta_y: 42.0,
            softness: 0.3,
            square: false,
        }];
        let paint = vec![
            TerrainLayerPaintStamp {
                x: 20.0,
                z: 0.0,
                radius: 15.0,
                strength: 1.0,
                softness: 0.25,
                square: false,
                layer_index: 1,
            },
            TerrainLayerPaintStamp {
                x: f32::NAN,
                z: 0.0,
                radius: f32::INFINITY,
                strength: 1.0,
                softness: 0.2,
                square: false,
                layer_index: 99,
            },
        ];

        // 1. Flat-datum terrain with no sculpt stays at exact y=0.0 with bright daylight grass/earth colors
        let flat_spec = TerrainMeshBuildSpec::new_procedural_terrain(
            1000.0,
            1000.0,
            24,
            100.0,
            None,
            &[],
            &[],
            None,
        )
        .with_flat_datum(true);
        let flat_built = TerrainMeshBuildStepper::new(flat_spec).build_blocking();
        let Some(VertexAttributeValues::Float32x3(flat_pos)) =
            flat_built.mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing flat positions");
        };
        assert!(
            flat_pos.iter().all(|p| p[1].abs() < 1e-5),
            "flat-datum terrain must stay strictly at y=0.0"
        );
        let Some(VertexAttributeValues::Float32x4(flat_cols)) =
            flat_built.mesh.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("missing flat colors");
        };
        assert!(
            flat_cols.iter().all(|c| c.iter().all(|v| v.is_finite())),
            "flat colors must all be finite"
        );

        // 2. Sculpted + thermally eroded + layer-painted terrain must be bit-identical between Sync & FrameSliced
        let spec = TerrainMeshBuildSpec::new_procedural_terrain(
            200.0,
            200.0,
            32,
            100.0,
            None,
            &[],
            &sculpt,
            None,
        )
        .with_flat_datum(true)
        .with_thermal_erosion(2)
        .with_layer_palette(vec![[0.22, 0.40, 0.12], [0.55, 0.44, 0.28]])
        .with_layer_paint_stamps(paint);
        let sync_built = TerrainMeshBuildStepper::new(spec.clone()).build_blocking();
        let mut sliced = TerrainMeshBuildStepper::new(spec);
        while !sliced.step_vertices(128) {}
        let sliced_built = sliced.into_built_mesh();

        assert_eq!(
            sync_built.mesh.attribute(Mesh::ATTRIBUTE_POSITION),
            sliced_built.mesh.attribute(Mesh::ATTRIBUTE_POSITION),
            "thermal erosion + sculpt must be bit-identical between sync and frame-sliced"
        );
        assert_eq!(
            sync_built.mesh.attribute(Mesh::ATTRIBUTE_COLOR),
            sliced_built.mesh.attribute(Mesh::ATTRIBUTE_COLOR),
            "layer paint colors must be bit-identical between sync and frame-sliced"
        );

        // Verify painted vertex at (20, 0) shifted toward warm land red/earth channel (> green dominance of grass)
        let Some(VertexAttributeValues::Float32x3(pts)) =
            sync_built.mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        let Some(VertexAttributeValues::Float32x4(cols)) =
            sync_built.mesh.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("missing colors");
        };
        assert!(cols.iter().all(|c| c.iter().all(|v| v.is_finite())));
        let center_y = pts
            .iter()
            .find(|p| p[0].abs() < 4.0 && p[2].abs() < 4.0)
            .expect("center")[1];
        assert!(
            center_y > 10.0,
            "sculpted peak at center must rise significantly, got {center_y}"
        );
        let painted_idx = pts
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                let da = (a[0] - 20.0).hypot(a[2]);
                let db = (b[0] - 20.0).hypot(b[2]);
                da.total_cmp(&db)
            })
            .expect("painted vertex")
            .0;
        let painted_col = cols[painted_idx];
        assert!(
            painted_col[0] > painted_col[1],
            "layer 1 (土地) paint must shift vertex color toward warm earth (r > g), got {painted_col:?}"
        );
    }

    #[test]
    fn json_heightfield_and_bicubic_sampling_work_across_formats_and_edge_cases() {
        // 1. 2D JSON array
        let json_2d = br#"[[0, 10, 20, 30], [5, 15, 25, 35], [10, 20, 30, 40], [15, 25, 35, 50]]"#;
        let (snap_2d, scale_2d) =
            TerrainHeightmapSnapshot::from_json_bytes(json_2d).expect("2D json heightfield");
        assert!((scale_2d.unwrap_or(0.0) - 50.0).abs() < 1e-4);
        assert!(snap_2d.sample_bicubic_normalized(0.0, 0.0) < 0.05);
        assert!(snap_2d.sample_bicubic_normalized(1.0, 1.0) > 0.95);
        let mid = snap_2d.sample_bicubic_normalized(0.5, 0.5);
        assert!(mid > 0.3 && mid < 0.7, "unexpected bicubic midpoint {mid}");

        // 2. Object JSON with explicit maxHeight and flat 1D heights
        let json_obj =
            br#"{"rows": 2, "cols": 2, "maxHeight": 120, "heights": [0.0, 0.5, 0.5, 1.0]}"#;
        let (snap_obj, scale_obj) =
            TerrainHeightmapSnapshot::from_json_bytes(json_obj).expect("object json heightfield");
        assert!((scale_obj.unwrap_or(0.0) - 120.0).abs() < 1e-4);
        assert!((snap_obj.sample_bicubic_normalized(1.0, 1.0) - 1.0).abs() < 1e-4);

        // 3. Invalid / empty / tiny JSON returns None safely
        assert!(TerrainHeightmapSnapshot::from_json_bytes(b"").is_none());
        assert!(TerrainHeightmapSnapshot::from_json_bytes(b"not json").is_none());
        assert!(TerrainHeightmapSnapshot::from_json_bytes(b"[1, 2]").is_none());

        // 4. read_terrain_height_scale prefers heightmapMaxHeight and defaults to 100.0
        let mut node = TwinSceneNode {
            id: "t".to_owned(),
            name: "地形".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Terrain,
            ..TwinSceneNode::default()
        };
        assert!((read_terrain_height_scale(&node) - 100.0).abs() < 1e-4);
        node.extra_props
            .insert("heightmapMaxHeight".to_owned(), TwinPropValue::Float(135.0));
        assert!((read_terrain_height_scale(&node) - 135.0).abs() < 1e-4);

        // 5. Non-zero-min raw DEM JSON uses relief span (10.0) instead of max_v (110.0) & strips UTF-8 BOM
        let bom_json = "\u{feff}[[100, 105], [105, 110]]";
        let (_snap_bom, scale_bom) =
            TerrainHeightmapSnapshot::from_json_bytes(bom_json.as_bytes()).expect("BOM json");
        assert!(
            (scale_bom.unwrap_or(0.0) - 10.0).abs() < 1e-4,
            "expected relief span 10.0, got {scale_bom:?}"
        );

        // 6. Key name inside string value does not hijack later colon, and non-positive maxHeight is ignored
        let tricky_json =
            br#"{"note": "ignore \"maxHeight\" label", "rows": 2, "cols": 2, "maxHeight": -25, "heights": [0, 10, 20, 40]}"#;
        let (_snap_tricky, scale_tricky) =
            TerrainHeightmapSnapshot::from_json_bytes(tricky_json).expect("tricky json");
        assert!(
            (scale_tricky.unwrap_or(0.0) - 40.0).abs() < 1e-4,
            "expected fallback relief span 40.0 when maxHeight <= 0, got {scale_tricky:?}"
        );
    }

    #[test]
    fn malformed_json_heightfield_terminates_cleanly_and_hidden_layer_preserves_palette_indices() {
        // 1. Hiding layer 0 (草地) must NOT shift layer 1 (土地) paint color, and hidden layer stamps are ignored
        let paint = vec![
            TerrainLayerPaintStamp {
                x: 0.0,
                z: 0.0,
                radius: 20.0,
                strength: 1.0,
                softness: 0.2,
                square: false,
                layer_index: 1,
            },
            TerrainLayerPaintStamp {
                x: 40.0,
                z: 0.0,
                radius: 20.0,
                strength: 1.0,
                softness: 0.2,
                square: false,
                layer_index: 2,
            },
        ];
        let spec = TerrainMeshBuildSpec::new_procedural_terrain(
            200.0,
            200.0,
            24,
            100.0,
            None,
            &[],
            &[],
            None,
        )
        .with_flat_datum(true)
        .with_layer_palette(vec![
            [0.20, 0.40, 0.12], // 0: 草地 (hidden)
            [0.55, 0.42, 0.25], // 1: 土地 (visible)
            [0.10, 0.20, 0.90], // 2: 蓝色层 (hidden)
        ])
        .with_layer_visibility(vec![false, true, false])
        .with_layer_paint_stamps(paint);
        let built = TerrainMeshBuildStepper::new(spec).build_blocking();
        let Some(VertexAttributeValues::Float32x3(pts)) =
            built.mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions");
        };
        let Some(VertexAttributeValues::Float32x4(cols)) =
            built.mesh.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("missing colors");
        };
        let idx_land = pts
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| a[0].hypot(a[2]).total_cmp(&b[0].hypot(b[2])))
            .expect("land vertex")
            .0;
        let col_land = cols[idx_land];
        assert!(
            col_land[0] > col_land[1],
            "visible layer 1 (土地) must still render warm earth when layer 0 is hidden, got {col_land:?}"
        );
        let idx_hidden = pts
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                (a[0] - 40.0)
                    .hypot(a[2])
                    .total_cmp(&(b[0] - 40.0).hypot(b[2]))
            })
            .expect("hidden layer vertex")
            .0;
        let col_hidden = cols[idx_hidden];
        assert!(
            col_hidden[2] < 0.5,
            "hidden layer 2 (blue) paint stamp must not tint surface, got {col_hidden:?}"
        );

        // 2. Malformed non-empty JSON blob in BinaryAssetHub terminates resolve_pending_terrain_heightmaps cleanly
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::TwinSceneDocument;
        use bevy::platform::collections::HashMap;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 65_536,
            mode: TerrainAsyncMode::FrameSliced,
        });
        let mut hub = BinaryAssetHub::default();
        let mut pending = HashMap::new();
        pending.insert(
            "/api/project-assets/bad/application/json".to_owned(),
            ("application/json".to_owned(), b"{}".to_vec()),
        );
        {
            let mut images = app.world_mut().resource_mut::<Assets<Image>>();
            hub.ingest_pending_assets(&mut pending, &HashMap::new(), None, &mut images);
        }
        app.insert_resource(hub);

        let mut terrain_node = TwinSceneNode {
            id: "terrain-bad-json".to_owned(),
            name: "地形".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Terrain,
            visible: true,
            payload: Some(TwinNodePayload::Terrain {
                width: 100.0,
                height: 100.0,
                subdivisions: 24,
                heightmap_url: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terrain_node.extra_props.insert(
            "terrain-json-path".to_owned(),
            TwinPropValue::Str("/api/project-assets/bad/application/json".to_owned()),
        );
        terrain_node.extra_props.insert(
            "terrainMode".to_owned(),
            TwinPropValue::Str("flat".to_owned()),
        );
        let doc = TwinSceneDocument {
            nodes: vec![terrain_node.clone()],
            ..TwinSceneDocument::default()
        };
        let material_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut registry: Mut<NodeVisualRegistry>| {
                        world.resource_scope(|world, hub_res: Mut<BinaryAssetHub>| {
                            let mut commands = world.commands();
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node: &terrain_node,
                                twin_doc: &doc,
                                material_map: &material_map,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                is_night: false,
                                weather_mods: crate::env::SlotSurfaceModifiers::default(),
                                selected: false,
                                hovered: false,
                                binary_hub: Some(&hub_res),
                                plot_scale: 1.0,
                                commands: &mut commands,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                visual_registry: &mut registry,
                                fx_diagnostics: None,
                            };
                            assert_eq!(spawn_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                        });
                    });
                });
            });
            world.flush();
        }
        app.add_systems(Update, resolve_pending_terrain_heightmaps);
        app.update();
        app.update();
        let entity = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "terrain-bad-json")
            .and_then(|r| r.root_entity)
            .expect("terrain entity");
        let rt = app
            .world()
            .entity(entity)
            .get::<TerrainSurfaceRuntime>()
            .expect("TerrainSurfaceRuntime");
        assert!(
            rt.applied,
            "malformed JSON heightfield must fall back and mark terrain.applied = true instead of looping forever"
        );
        assert!(
            rt.terrain_json_path.is_none(),
            "malformed JSON path must be cleared after fallback"
        );
    }

    #[test]
    fn sculpt_commands_support_smooth_flatten_hole_carve_restore_and_seeded_alpine() {
        // 1. Displace -> Smooth reduces sharp peak height and gradient variance
        let raise_cmd = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 18.0,
            value: 36.0,
            softness: 0.1,
            square: false,
            kind: TerrainSculptKind::Displace,
        };
        let raised = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![raise_cmd]),
        )
        .build_blocking();

        let smooth_cmd = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 25.0,
            value: 0.9,
            softness: 0.4,
            square: false,
            kind: TerrainSculptKind::Smooth,
        };
        let smoothed = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![raise_cmd, smooth_cmd]),
        )
        .build_blocking();

        let center_idx = 10 * 21 + 10;
        let raised_y = match raised.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(pts)) => pts[center_idx][1],
            _ => panic!("missing positions"),
        };
        let smoothed_y = match smoothed.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(pts)) => pts[center_idx][1],
            _ => panic!("missing positions"),
        };
        assert!(
            raised_y > 30.0 && smoothed_y < raised_y - 1.0 && smoothed_y > 10.0,
            "Smooth must relax sharp peak: raised={raised_y}, smoothed={smoothed_y}"
        );

        // 2. Flatten levels peak down to target_y = 12.0 (and chronological Displace after Flatten rises above 12.0)
        let flatten_cmd = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 30.0,
            value: 12.0,
            softness: 0.2,
            square: false,
            kind: TerrainSculptKind::Flatten,
        };
        let flattened = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![raise_cmd, flatten_cmd]),
        )
        .build_blocking();
        let flat_y = match flattened.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(pts)) => pts[center_idx][1],
            _ => panic!("missing positions"),
        };
        assert!(
            (flat_y - 12.0).abs() < 2.5,
            "Flatten must pull peak close to target_y=12.0, got {flat_y}"
        );

        // 3. Hole carve removes triangles from index buffer; restore re-adds them
        let full_indices = match flattened.mesh.indices() {
            Some(Indices::U32(idx)) => idx.len(),
            _ => panic!("missing indices"),
        };
        let hole_carve = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 15.0,
            value: 1.0,
            softness: 0.1,
            square: false,
            kind: TerrainSculptKind::Hole,
        };
        let hollowed = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![hole_carve]),
        )
        .build_blocking();
        let hole_indices = match hollowed.mesh.indices() {
            Some(Indices::U32(idx)) => idx.len(),
            _ => panic!("missing indices"),
        };
        assert!(
            hole_indices < full_indices,
            "Hole carve must omit triangles: full={full_indices}, hole={hole_indices}"
        );
        assert!(
            hollowed.hole_cells.iter().any(|&h| h),
            "BuiltTerrainMesh must expose carved hole_cells for raycast collider"
        );

        let hole_restore = TerrainSculptCommand {
            value: -1.0,
            ..hole_carve
        };
        let restored = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![hole_carve, hole_restore]),
        )
        .build_blocking();
        let restored_indices = match restored.mesh.indices() {
            Some(Indices::U32(idx)) => idx.len(),
            _ => panic!("missing indices"),
        };
        assert_eq!(
            restored_indices, full_indices,
            "Restoring hole must recover all triangles"
        );
        assert!(restored.hole_cells.is_empty());

        // 4. All-hole extreme edge case never produces empty index buffer
        let giant_hole = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 500.0,
            value: 1.0,
            softness: 0.0,
            square: true,
            kind: TerrainSculptKind::Hole,
        };
        let all_hollow = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                8,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![giant_hole]),
        )
        .build_blocking();
        let all_hole_idx_len = match all_hollow.mesh.indices() {
            Some(Indices::U32(idx)) => idx.len(),
            _ => panic!("missing indices"),
        };
        assert_eq!(
            all_hole_idx_len, 3,
            "All-hole terrain keeps single degenerate guard triangle"
        );

        // 5. Seed 0 matches evaluate_default_alpine_relief bit-for-bit; seed 1 produces distinct mountain relief
        let h_default = evaluate_default_alpine_relief(120.0, -90.0, 1000.0, 1000.0, 100.0);
        let h_seed0 = evaluate_alpine_relief_with_seed(120.0, -90.0, 1000.0, 1000.0, 100.0, 0);
        let h_seed1 = evaluate_alpine_relief_with_seed(120.0, -90.0, 1000.0, 1000.0, 100.0, 1);
        assert_eq!(h_default, h_seed0);
        assert!(
            (h_seed1 - h_seed0).abs() > 0.1,
            "Non-zero seed must produce distinct mountain relief"
        );

        // 6. Wire decoding of sculptStamps codes 0..=7
        let mut node = TwinSceneNode {
            id: "t-decode".to_owned(),
            name: "地形".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Terrain,
            ..TwinSceneNode::default()
        };
        node.extra_props.insert(
            "sculptStamps".to_owned(),
            TwinPropValue::FloatList(vec![
                10.0, 20.0, 30.0, 15.0, 0.2, 0.0, // Displace circle
                10.0, 20.0, 30.0, 0.6, 0.3, 2.0, // Smooth circle
                10.0, 20.0, 30.0, 18.0, 0.2,
                5.0, // Flatten square (world_y=18 -> local 13 when origin.y=5)
                10.0, 20.0, 12.0, -1.0, 0.1, 6.0, // Hole restore circle
            ]),
        );
        let cmds = parse_terrain_sculpt_commands(
            &node,
            bevy::math::Affine3A::from_translation(Vec3::new(2.0, 5.0, -4.0)),
        );
        assert_eq!(cmds.len(), 4);
        assert_eq!(cmds[0].kind, TerrainSculptKind::Displace);
        assert!(!cmds[0].square);
        assert!((cmds[0].x - 8.0).abs() < 1e-4 && (cmds[0].z - 24.0).abs() < 1e-4);
        assert_eq!(cmds[1].kind, TerrainSculptKind::Smooth);
        assert_eq!(cmds[2].kind, TerrainSculptKind::Flatten);
        assert!(cmds[2].square);
        assert!((cmds[2].value - 13.0).abs() < 1e-4);
        assert_eq!(cmds[3].kind, TerrainSculptKind::Hole);
        assert_eq!(cmds[3].value, -1.0);

        // 7. Rotated & scaled terrain (yaw=90deg, scale=[2, 1.5, 2], translation=[10, 5, -4]):
        //    sculpt commands & collider must agree exactly in world space.
        let xform_affine = bevy::math::Affine3A::from_scale_rotation_translation(
            Vec3::new(2.0, 1.5, 2.0),
            Quat::from_rotation_y(std::f32::consts::FRAC_PI_2),
            Vec3::new(10.0, 5.0, -4.0),
        );
        let mut xform_node = node.clone();
        // World target (30, _, -4) -> offset from origin is (+20, 0, 0); rotated -90deg around Y -> (0, 0, +20); divided by scale 2 -> local (0, 0, 10)
        xform_node.extra_props.insert(
            "sculptStamps".to_owned(),
            TwinPropValue::FloatList(vec![
                30.0, -4.0, 20.0, 18.0, 0.1,
                0.0, // Displace +18m world -> +12m local, radius 20m world -> 10m local
                30.0, -4.0, 20.0, 14.0, 0.1,
                4.0, // Flatten to world y=14 -> local (14-5)/1.5 = 6.0
            ]),
        );
        let xcmds = parse_terrain_sculpt_commands(&xform_node, xform_affine);
        assert_eq!(xcmds.len(), 2);
        assert!(
            xcmds[0].x.abs() < 1e-3 && (xcmds[0].z - 10.0).abs() < 1e-3,
            "got {:?}",
            xcmds[0]
        );
        assert!((xcmds[0].radius - 10.0).abs() < 1e-3);
        assert!((xcmds[0].value - 12.0).abs() < 1e-3);
        assert!((xcmds[1].value - 6.0).abs() < 1e-3);

        // Build terrain with just the displaced stamp and confirm collider raycast at world (30, _, -4) hits ~23m (=5 + 12*1.5)
        let xbuilt = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![xcmds[0]]),
        )
        .build_blocking();
        let xpts = match xbuilt.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(pts)) => pts,
            _ => panic!("missing positions"),
        };
        let xcol = TerrainHeightfieldCollider::from_positions(
            "t-xform".to_owned(),
            100.0,
            100.0,
            20,
            xpts,
            xbuilt.hole_cells,
            xform_affine,
        )
        .expect("xform collider");
        let sampled_peak = xcol
            .sample_world_height(30.0, -4.0, false)
            .expect("sampled world peak");
        assert!(
            (sampled_peak - 23.0).abs() < 0.5,
            "world peak at (30,-4) on rotated/scaled terrain must be ~23.0m, got {sampled_peak}"
        );

        // 8. Thermal erosion must preserve Flatten (e.g. Ctrl+Flatten to 0m) pads next to steep cliffs
        let steep_cliff = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 35.0,
            value: 45.0,
            softness: 0.1,
            square: false,
            kind: TerrainSculptKind::Displace,
        };
        let flat_zero = TerrainSculptCommand {
            x: 0.0,
            z: 0.0,
            radius: 15.0,
            value: 0.0,
            softness: 0.05,
            square: false,
            kind: TerrainSculptKind::Flatten,
        };
        let eroded_with_pad = TerrainMeshBuildStepper::new(
            TerrainMeshBuildSpec::new_procedural_terrain(
                100.0,
                100.0,
                20,
                100.0,
                None,
                &[],
                &[],
                None,
            )
            .with_flat_datum(true)
            .with_sculpt_commands(vec![steep_cliff, flat_zero, flat_zero])
            .with_thermal_erosion(2),
        )
        .build_blocking();
        let pad_center_y = match eroded_with_pad.mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(pts)) => pts[center_idx][1],
            _ => panic!("missing positions"),
        };
        assert!(
            pad_center_y.abs() < 0.5,
            "thermal erosion must not dump cliff talus onto freshly flattened 0m pad, got {pad_center_y}"
        );
    }

    #[test]
    fn resolve_pending_terrain_heightmaps_skips_despawned_entities() {
        #[derive(Resource, Default)]
        struct PendingDespawn(Option<Entity>);

        fn despawn_in_post_update(
            mut commands: Commands<'_, '_>,
            mut target: ResMut<'_, PendingDespawn>,
        ) {
            if let Some(ent) = target.0.take() {
                commands.entity(ent).despawn();
            }
        }

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<PendingDespawn>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 250,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.add_systems(
            PostUpdate,
            (despawn_in_post_update, resolve_pending_terrain_heightmaps).chain(),
        );

        let mesh_handle = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::new(
                bevy::mesh::PrimitiveTopology::TriangleList,
                bevy::asset::RenderAssetUsages::MAIN_WORLD,
            ));
        let ent = app
            .world_mut()
            .spawn(TerrainSurfaceRuntime {
                slot: 0,
                node_id: "terrain-despawn".to_owned(),
                mesh_handle,
                heightmap_handle: None,
                heightmap_url: None,
                terrain_json_path: None,
                width: 40.0,
                height: 40.0,
                subdivisions: 16,
                current_subdivisions: 2,
                height_scale: 10.0,
                height_scale_override: false,
                flat_datum: true,
                terrain_seed: 1,
                flatten_zones: Vec::new(),
                sculpt_stamps: Vec::new(),
                sculpt_commands: Vec::new(),
                layer_paint_stamps: Vec::new(),
                layer_palette: Vec::new(),
                layer_visibility: Vec::new(),
                thermal_erosion_iters: 0,
                custom_layer_tints: None,
                mesh_revision: 0,
                rebuild_generation: 0,
                prefer_sync_rebuild: false,
                material_signature: 0,
                applied: false,
            })
            .id();
        app.world_mut().resource_mut::<PendingDespawn>().0 = Some(ent);

        app.update();
        assert!(app.world().get_entity(ent).is_err());
    }

    #[test]
    fn def_twin_04_terrain_rgb_image_decodes_mapbox_elevation_heightmap() {
        // Mapbox Terrain-RGB formula: h = -10000 + ((R*65536 + G*256 + B) * 0.1)
        // Encode h = 0.0m => 100_000 = (1 << 16) + (134 << 8) + 160 => RGB(1, 134, 160)
        // Encode h = 500.0m => 105_000 = (1 << 16) + (154 << 8) + 40 => RGB(1, 154, 40)
        let img = Image::new(
            bevy::render::render_resource::Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            bevy::render::render_resource::TextureDimension::D2,
            vec![
                1, 134, 160, 255, // 0.0 m
                1, 154, 40, 255, // 500.0 m
                1, 134, 160, 255, // 0.0 m
                1, 154, 40, 255, // 500.0 m
            ],
            bevy::render::render_resource::TextureFormat::Rgba8UnormSrgb,
            bevy::asset::RenderAssetUsages::MAIN_WORLD,
        );
        let (snap, max_h) = TerrainHeightmapSnapshot::from_terrain_rgb_image(
            &img,
            crate::gis::terrain_gis::TerrainRgbEncoding::Mapbox,
        )
        .expect("Mapbox Terrain-RGB image must decode");
        assert_eq!(snap.width, 2);
        assert_eq!(snap.height, 2);
        assert!(
            (max_h - 500.0).abs() < 1.0,
            "decoded elevation span must be ~500m, got {max_h}"
        );
        // Normalized R32Float samples: 0.0 m -> 0.0, 500.0 m -> 1.0
        let s0 = f32::from_le_bytes(snap.bytes[0..4].try_into().expect("f32"));
        let s1 = f32::from_le_bytes(snap.bytes[4..8].try_into().expect("f32"));
        assert!(s0.abs() < 1e-3, "expected normalized 0.0, got {s0}");
        assert!((s1 - 1.0).abs() < 1e-3, "expected normalized 1.0, got {s1}");
    }
}
