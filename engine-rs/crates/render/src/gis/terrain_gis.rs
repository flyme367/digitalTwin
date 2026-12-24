//! GIS Terrain (`CesiumTerrain`, `ArcGisTerrain`, `Preset`) ENU heightfield mesh synthesis,
//! polygon flattening (`TwinTerrainFlattenZone`) with 2.5m smoothstep skirts (`F10.2`, `U7.3`),
//! and cross-platform non-blocking asynchronous mesh building (`wasm32` frame-sliced + native multi-threaded).

use bevy::{
    camera::primitives::Aabb, ecs::system::SystemParam, light::NotShadowCaster,
    mesh::VertexAttributeValues, prelude::*,
};
use digitaltwin_scene::{
    TwinGisTerrainProvider, TwinNodePayload, TwinPropValue, TwinSceneNode, TwinTerrainFlattenZone,
};

use super::GisLayerConfig;
use crate::{
    asset_hub::BinaryAssetHub,
    materials::{
        AoBakeCache, MaterialResolveInput, resolve_node_material,
        terrain::{
            AncestorTransformQuery, DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS, TerrainAsyncBuildTask,
            TerrainAsyncConfig, TerrainBuildStage, TerrainFrameSliceBudgetState,
            TerrainHeightmapSnapshot, TerrainMeshBuildSpec, TerrainMeshBuildStepper,
            TerrainSurfaceRuntime, commit_built_terrain_mesh, compute_world_bounds_from_aabb,
            resolve_live_world_affine,
        },
    },
    node_props::prop_bool,
    postfx::quality::{enu_offset_vec3, resolve_world_origin_llh},
    registry::{NodeVisualRegistry, TerrainHeightfieldCollider},
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
    shading::SlotViewportShading,
};

/// Maximum grid subdivisions per axis for `GisTerrain` meshes (`129*129 = 16,641` vertices < `1M` U8.2).
pub const MAX_GIS_TERRAIN_SUBDIVISIONS: u32 = 128;

/// Runtime component attached to spawned `GisTerrain` entities for non-blocking high-resolution
/// relief synthesis, deferred heightmap upgrades, and imagery draping.
#[derive(Component, Debug, Clone)]
pub struct PendingGisTerrain {
    /// Canvas slot index.
    pub slot: usize,
    /// Source node ID.
    pub node_id: String,
    /// Whether this terrain node is visible in the scene document.
    pub node_visible: bool,
    /// Terrain provider kind.
    pub provider: TwinGisTerrainProvider,
    /// Optional preset ID (`hangzhou-terrain`, `xian-terrain`, `ninghai-terrain`, etc.) for regional relief.
    pub preset_id: Option<String>,
    /// Optional heightmap URL resolved via [`BinaryAssetHub`].
    pub heightmap_url: Option<String>,
    /// Optional Terrain-RGB / Terrarium encoding used to decode RGB DEM tiles (`DEF-TWIN-04`).
    pub terrain_encoding: Option<TerrainRgbEncoding>,
    /// Optional resolved heightmap `Handle<Image>`.
    pub heightmap_handle: Option<Handle<Image>>,
    /// Default terrain `StandardMaterial` handle (present when no explicit custom `material_id` was bound), eligible for `GisImagery` draping.
    pub default_material: Option<Handle<StandardMaterial>>,
    /// Terrain X span in meters.
    pub width: f32,
    /// Terrain Z span in meters.
    pub depth: f32,
    /// Target grid subdivisions per axis (`<= 128`).
    pub subdivisions: u32,
    /// Active grid subdivisions currently baked into `mesh_handle` (starts at coarse preview when `subdivisions > 16`).
    pub current_subdivisions: u32,
    /// Elevation amplitude in meters (including vertical exaggeration).
    pub height_scale: f32,
    /// Whether `请求光照信息` (`requestVertexNormals`) is enabled on this terrain node.
    pub request_vertex_normals: bool,
    /// Whether `显示水面` (`requestWaterMask`) is enabled on this terrain node.
    pub request_water_mask: bool,
    /// Flatten zones already converted into local XZ coordinates.
    pub local_flatten_zones: Vec<TwinTerrainFlattenZone>,
    /// Target mesh handle.
    pub mesh_handle: Handle<Mesh>,
    /// Monotonic counter incremented each time `mesh_handle` receives an upgraded heightfield mesh.
    pub mesh_revision: u64,
    /// Monotonic rebuild request generation incremented by [`Self::mark_dirty_for_rebuild`] so stale
    /// in-flight background or frame-sliced tasks are superseded immediately.
    pub rebuild_generation: u64,
    /// True once heightmap displacement has been baked into `mesh_handle`.
    pub applied_heightmap: bool,
}

impl PendingGisTerrain {
    /// Marks this GIS terrain surface dirty so `poll_pending_gis_terrain` cancels/supersedes
    /// any in-flight task and schedules a fresh non-blocking DEM rebuild on the next tick.
    pub fn mark_dirty_for_rebuild(&mut self) {
        self.rebuild_generation = self.rebuild_generation.wrapping_add(1);
        self.current_subdivisions = 0;
        self.applied_heightmap = false;
    }

    /// Updates `heightmap_url`, clears any cached `heightmap_handle`, and marks this GIS terrain
    /// dirty for an immediate non-blocking rebuild.
    pub fn set_heightmap_url(&mut self, url: Option<String>) {
        self.heightmap_url = url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(str::to_owned);
        self.heightmap_handle = None;
        self.mark_dirty_for_rebuild();
    }
}

fn read_f32_prop(node: &TwinSceneNode, keys: &[&str], default_val: f32) -> f32 {
    for (k, v) in &node.extra_props {
        if keys.iter().any(|cand| k == cand) {
            let parsed = match v {
                TwinPropValue::Float(f) if f.is_finite() => Some(*f as f32),
                TwinPropValue::Int(i) => Some(*i as f32),
                TwinPropValue::Str(s) => s.trim().parse::<f32>().ok().filter(|x| x.is_finite()),
                _ => None,
            };
            if let Some(val) = parsed {
                return val;
            }
        }
    }
    default_val
}

fn read_u32_prop(node: &TwinSceneNode, keys: &[&str], default_val: u32) -> u32 {
    for (k, v) in &node.extra_props {
        if keys.iter().any(|cand| k == cand) {
            let parsed = match v {
                TwinPropValue::Int(i) if *i > 0 => Some(*i as u32),
                TwinPropValue::Float(f) if f.is_finite() && *f > 0.0 => Some(*f as u32),
                TwinPropValue::Str(s) => s.trim().parse::<u32>().ok().filter(|x| *x > 0),
                _ => None,
            };
            if let Some(val) = parsed {
                return val;
            }
        }
    }
    default_val
}

/// Converts a [`TwinTerrainFlattenZone`] into local terrain XZ space.
///
/// Coordinates that look like `[lon_deg, lat_deg, alt_m]` near `origin_llh` are projected
/// into ENU meters and offset by `-node_center`; local ENU coordinates are kept directly.
#[must_use]
pub fn localize_flatten_zone(
    zone: &TwinTerrainFlattenZone,
    origin_llh: [f64; 3],
    node_center: Vec3,
) -> TwinTerrainFlattenZone {
    let looks_geodetic = zone.polygon.iter().any(|p| {
        p[0].is_finite()
            && p[1].is_finite()
            && p[0].abs() <= 180.0
            && p[1].abs() <= 90.0
            && (p[0] - origin_llh[0]).abs() < 2.0
            && (p[1] - origin_llh[1]).abs() < 2.0
            && (origin_llh[0].abs() > 1.0 || origin_llh[1].abs() > 1.0)
    });

    let polygon = if looks_geodetic {
        zone.polygon
            .iter()
            .map(|p| {
                let enu = enu_offset_vec3(
                    p[0],
                    p[1],
                    p[2],
                    origin_llh[0],
                    origin_llh[1],
                    origin_llh[2],
                );
                [
                    f64::from(enu.x - node_center.x),
                    f64::from(enu.y - node_center.y),
                    f64::from(enu.z - node_center.z),
                ]
            })
            .collect()
    } else {
        zone.polygon.clone()
    };

    TwinTerrainFlattenZone {
        id: zone.id.clone(),
        name: zone.name.clone(),
        polygon,
        height_offset: zone.height_offset,
    }
}

/// Builds a GIS terrain heightfield [`Mesh`] with optional `heightmap`, procedural fallback relief,
/// and `TwinTerrainFlattenZone` polygon flattening (`2.5m` smoothstep edge blending).
#[must_use]
pub fn build_gis_terrain_mesh(
    width: f32,
    depth: f32,
    subdivisions: u32,
    heightmap: Option<&Image>,
    height_scale: f32,
    provider: TwinGisTerrainProvider,
    flatten_zones: &[TwinTerrainFlattenZone],
) -> Mesh {
    build_gis_terrain_mesh_with_preset(
        width,
        depth,
        subdivisions,
        heightmap,
        height_scale,
        provider,
        None,
        flatten_zones,
    )
}

/// Terrain-RGB elevation encoding format supported by Mapbox and AWS Terrarium tiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerrainRgbEncoding {
    /// Mapbox Terrain-RGB: `height = -10000 + ((R * 65536 + G * 256 + B) * 0.1)`.
    Mapbox,
    /// Mapzen / AWS Terrarium: `height = (R * 256 + G + B / 256) - 32768`.
    Terrarium,
}

/// Detects Mapbox Terrain-RGB or AWS Terrarium DEM encoding from node props or URL (`DEF-TWIN-04`).
#[must_use]
pub fn detect_terrain_rgb_encoding(
    node: Option<&TwinSceneNode>,
    url: Option<&str>,
) -> Option<TerrainRgbEncoding> {
    if let Some(n) = node {
        for key in ["terrainEncoding", "terrain-encoding", "demEncoding", "encoding"] {
            if let Some(TwinPropValue::Str(raw)) = n.extra_props.get(key) {
                let norm = raw.trim().to_ascii_lowercase();
                if norm.contains("terrarium") || norm.contains("aws") || norm.contains("mapzen") {
                    return Some(TerrainRgbEncoding::Terrarium);
                }
                if norm.contains("mapbox") || norm.contains("terrain-rgb") || norm == "rgb" {
                    return Some(TerrainRgbEncoding::Mapbox);
                }
            }
        }
    }
    if let Some(u) = url {
        let lower = u.trim().to_ascii_lowercase();
        if lower.contains("terrarium") || lower.contains("elevation-tiles-prod") {
            return Some(TerrainRgbEncoding::Terrarium);
        }
        if lower.contains("terrain-rgb") || lower.contains("terrainrgb") {
            return Some(TerrainRgbEncoding::Mapbox);
        }
    }
    None
}

/// Decodes a single Terrain-RGB texel `(r, g, b)` into elevation in meters.
#[must_use]
pub fn decode_terrain_rgb_height(encoding: TerrainRgbEncoding, r: u8, g: u8, b: u8) -> f32 {
    let rf = f64::from(r);
    let gf = f64::from(g);
    let bf = f64::from(b);
    let meters = match encoding {
        TerrainRgbEncoding::Mapbox => -10_000.0 + ((rf * 65_536.0 + gf * 256.0 + bf) * 0.1),
        TerrainRgbEncoding::Terrarium => (rf * 256.0 + gf + bf / 256.0) - 32_768.0,
    };
    meters as f32
}

/// Regional variant of [`build_gis_terrain_mesh`] honoring preset-specific DEM morphology.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn build_gis_terrain_mesh_with_preset(
    width: f32,
    depth: f32,
    subdivisions: u32,
    heightmap: Option<&Image>,
    height_scale: f32,
    provider: TwinGisTerrainProvider,
    preset_id: Option<&str>,
    flatten_zones: &[TwinTerrainFlattenZone],
) -> Mesh {
    let snapshot = heightmap.and_then(TerrainHeightmapSnapshot::from_image);
    let spec = TerrainMeshBuildSpec::new_gis_terrain(
        width,
        depth,
        subdivisions,
        MAX_GIS_TERRAIN_SUBDIVISIONS,
        height_scale,
        snapshot,
        provider,
        preset_id,
        flatten_zones,
    );
    TerrainMeshBuildStepper::new(spec).build_blocking().mesh
}

/// Spawns a `TwinNodeKind::GisTerrain` ENU-anchored heightfield entity (`F10.2`, `U7.3`, `E1`).
pub fn spawn_gis_terrain_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let (provider, preset_id, url, flatten_zones) = match &ctx.node.payload {
        Some(TwinNodePayload::GisTerrain {
            provider,
            preset_id,
            url,
            flatten_zones,
            ..
        }) => (
            *provider,
            preset_id.clone(),
            url.clone(),
            flatten_zones.clone(),
        ),
        _ => (
            TwinGisTerrainProvider::CesiumTerrain,
            None,
            None,
            Vec::new(),
        ),
    };

    let gis_cfg = GisLayerConfig::from_twin_doc(ctx.twin_doc);
    ctx.visual_registry.set_gis_layer_config(ctx.slot, gis_cfg);

    let width = if ctx.node.scale[0].abs() > 1.5 {
        ctx.node.scale[0].abs()
    } else {
        read_f32_prop(ctx.node, &["width", "terrainWidth", "sizeX"], 200.0).clamp(2.0, 20_000.0)
    };
    let depth = if ctx.node.scale[2].abs() > 1.5 {
        ctx.node.scale[2].abs()
    } else {
        read_f32_prop(ctx.node, &["depth", "terrainDepth", "sizeZ"], 200.0).clamp(2.0, 20_000.0)
    };
    let request_vertex_normals = prop_bool(
        ctx.node,
        &["requestVertexNormals", "request-vertex-normals"],
        true,
    );
    let request_water_mask = prop_bool(
        ctx.node,
        &["requestWaterMask", "request-water-mask"],
        false,
    );
    let subdivisions = read_u32_prop(ctx.node, &["subdivisions", "segments"], 64)
        .clamp(4, MAX_GIS_TERRAIN_SUBDIVISIONS);
    let base_height_scale = read_f32_prop(
        ctx.node,
        &["heightScale", "height-scale", "height_scale", "maxHeight"],
        if ctx.node.scale[1].abs() > 1.5 {
            ctx.node.scale[1].abs()
        } else {
            22.0
        },
    );
    let exaggeration =
        read_f32_prop(ctx.node, &["exaggeration", "verticalExaggeration"], 1.0).clamp(0.05, 50.0);
    let height_scale = (base_height_scale * exaggeration).clamp(0.0, 4_000.0);

    let origin = resolve_world_origin_llh(&ctx.twin_doc.scene_settings.world_origin);
    let local_zones: Vec<TwinTerrainFlattenZone> = flatten_zones
        .iter()
        .map(|z| localize_flatten_zone(z, origin, ctx.world_transform.translation))
        .collect();

    let normalized_url = url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned);
    let terrain_encoding = detect_terrain_rgb_encoding(Some(ctx.node), normalized_url.as_deref());
    let heightmap_handle = normalized_url
        .as_deref()
        .and_then(|u| ctx.binary_hub.and_then(|hub| hub.resolve_image(u, true)));

    let preview_subdivisions = subdivisions.min(DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS);
    let preview_built = TerrainMeshBuildStepper::new(TerrainMeshBuildSpec::new_gis_terrain(
        width,
        depth,
        preview_subdivisions,
        MAX_GIS_TERRAIN_SUBDIVISIONS,
        height_scale,
        None,
        provider,
        preset_id.as_deref(),
        &local_zones,
    ))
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

    let has_custom_material = ctx.node.material_id.is_some();
    let mat_handle = if has_custom_material {
        resolve_node_material(
            &MaterialResolveInput {
                node: ctx.node,
                material_map: ctx.material_map,
                is_night: ctx.is_night,
                weather_mods: ctx.weather_mods,
                selected: ctx.selected,
                hovered: ctx.hovered,
                binary_hub: ctx.binary_hub,
            },
            ctx.materials,
        )
    } else {
        let (perceptual_roughness, reflectance) = if gis_cfg.enable_lighting {
            (0.52, 0.68)
        } else {
            (0.90, 0.35)
        };
        let mut mat = StandardMaterial {
            base_color: gis_cfg.effective_globe_color(),
            perceptual_roughness,
            reflectance,
            metallic: 0.0,
            unlit: !request_vertex_normals,
            ..default()
        };
        if ctx.selected {
            mat.emissive = LinearRgba::rgb(0.05, 0.28, 0.55);
        } else if ctx.hovered {
            mat.emissive = LinearRgba::rgb(0.02, 0.14, 0.30);
        }
        ctx.materials.add(mat)
    };
    let default_material = (!has_custom_material).then(|| mat_handle.clone());
    let enabled = !matches!(
        ctx.node.extra_props.get("enable"),
        Some(TwinPropValue::Bool(false))
    );
    let node_visible = ctx.node.visible && enabled;

    let mut local_tf = ctx.local_transform;
    local_tf.scale = Vec3::ONE;
    let initial_global_tf = if ctx.parent_entity.is_none() {
        GlobalTransform::from(local_tf)
    } else {
        let mut world_tf = ctx.world_transform;
        if (ctx.local_transform.scale - Vec3::ONE).length_squared() >= 1e-6 {
            world_tf.scale = Vec3::ONE;
        }
        GlobalTransform::from(world_tf)
    };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_handle.clone()),
        MeshMaterial3d(mat_handle.clone()),
        preview_aabb,
        local_tf,
        initial_global_tf,
        if node_visible {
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
        PendingGisTerrain {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            node_visible,
            provider,
            preset_id,
            heightmap_url: normalized_url,
            terrain_encoding,
            heightmap_handle,
            default_material,
            width,
            depth,
            subdivisions,
            current_subdivisions: preview_subdivisions,
            height_scale,
            request_vertex_normals,
            request_water_mask,
            local_flatten_zones: local_zones,
            mesh_handle,
            mesh_revision: 1,
            rebuild_generation: 0,
            applied_heightmap: false,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if !gis_cfg.shadows && should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    }

    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat_handle);

    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        compute_world_bounds_from_aabb(&preview_aabb, initial_global_tf.affine()),
    );
    if node_visible
        && let Some((pts, hole_cells, w, d, subs)) = preview_collider_data
        && let Some(collider) = TerrainHeightfieldCollider::from_positions(
            ctx.node.id.clone(),
            w,
            d,
            subs,
            &pts,
            hole_cells,
            initial_global_tf.affine(),
        )
    {
        ctx.visual_registry.set_terrain_collider(ctx.slot, collider);
    }

    NodeSpawnOutcome::Handled
}

type PendingGisTerrainQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static mut PendingGisTerrain,
        Option<&'static mut TerrainAsyncBuildTask>,
        Option<&'static mut Aabb>,
        Option<&'static Transform>,
        Option<&'static GlobalTransform>,
        Option<&'static ChildOf>,
    ),
>;

/// System parameters for [`poll_pending_gis_terrain`].
#[derive(SystemParam)]
pub struct GisTerrainPollParams<'w, 's> {
    commands: Commands<'w, 's>,
    frame_count: Option<Res<'w, bevy::diagnostic::FrameCount>>,
    async_config: Option<Res<'w, TerrainAsyncConfig>>,
    budget_state: Option<ResMut<'w, TerrainFrameSliceBudgetState>>,
    binary_hub: Option<Res<'w, BinaryAssetHub>>,
    images: Option<Res<'w, Assets<Image>>>,
    meshes: Option<ResMut<'w, Assets<Mesh>>>,
    visual_registry: Option<ResMut<'w, NodeVisualRegistry>>,
    shading: Option<ResMut<'w, SlotViewportShading>>,
    ao_bake_cache: Option<ResMut<'w, AoBakeCache>>,
    ancestors: AncestorTransformQuery<'w, 's>,
    other_terrains: Query<'w, 's, &'static TerrainSurfaceRuntime, Without<PendingGisTerrain>>,
    query: PendingGisTerrainQuery<'w, 's>,
}

/// Drives non-blocking high-resolution DEM synthesis and deferred heightmap displacement
/// onto spawned `GisTerrain` meshes.
///
/// # Panics
/// Panics only if an internal worker thread panicked while holding a background task mutex.
pub fn poll_pending_gis_terrain(mut params: GisTerrainPollParams<'_, '_>) {
    let Some(mut mesh_assets) = params.meshes else {
        return;
    };
    let cfg = params.async_config.as_deref().copied().unwrap_or_default();

    let mut active_entities: Vec<Entity> = Vec::new();
    for (entity, mut pending, task_opt, _, _, _, _) in &mut params.query {
        if pending.applied_heightmap {
            if task_opt.is_some() {
                params
                    .commands
                    .entity(entity)
                    .try_remove::<TerrainAsyncBuildTask>();
            }
            continue;
        }

        if let Some(url) = pending.heightmap_url.as_deref()
            && let Some(hub) = params.binary_hub.as_deref()
        {
            pending.heightmap_handle = hub.resolve_image(url, true);
        }

        let target_subs = pending.subdivisions.clamp(2, MAX_GIS_TERRAIN_SUBDIVISIONS);
        let heightmap_ready = pending
            .heightmap_handle
            .as_ref()
            .and_then(|h| params.images.as_deref()?.get(h))
            .is_some_and(TerrainHeightmapSnapshot::is_image_ready);

        if !heightmap_ready && pending.current_subdivisions >= target_subs {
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

    let active_proc_count = params
        .other_terrains
        .iter()
        .filter(|t| t.needs_cpu_build(params.binary_hub.as_deref(), params.images.as_deref()))
        .count();
    let gis_count = active_entities.len();
    let frame_opt = params.frame_count.as_deref().map(|fc| fc.0);
    let (avail_budget, start_cursor) = match params.budget_state.as_deref_mut() {
        Some(bs) => (
            bs.begin_pass(frame_opt, cfg.frame_slice_vertex_budget),
            bs.gis_cursor(),
        ),
        None => (cfg.frame_slice_vertex_budget.max(1), 0),
    };
    let mut pass_remaining = if active_proc_count == 0 || avail_budget == 0 {
        avail_budget
    } else {
        (avail_budget.saturating_mul(gis_count) / (gis_count + active_proc_count))
            .max(1)
            .min(avail_budget)
    };
    let start = start_cursor % gis_count;
    let mut sliced_steps = 0_usize;

    for offset in 0..gis_count {
        let entity = active_entities[(start + offset) % gis_count];
        let Ok((_, mut pending, mut task_opt, mut aabb_opt, tf, gt, child_of)) =
            params.query.get_mut(entity)
        else {
            continue;
        };

        let target_subs = pending.subdivisions.clamp(2, MAX_GIS_TERRAIN_SUBDIVISIONS);
        let req_gen = pending.rebuild_generation;
        let ready_image = pending
            .heightmap_handle
            .as_ref()
            .and_then(|h| params.images.as_deref()?.get(h))
            .filter(|img| TerrainHeightmapSnapshot::is_image_ready(img));

        let rem_entities = gis_count - offset;
        let share_for_slice = if pass_remaining == 0 {
            0
        } else {
            (pass_remaining / rem_entities).max(1)
        };

        if let Some(image) = ready_image {
            let needs_heightmap_task = task_opt.as_ref().is_none_or(|t| {
                t.stage() != TerrainBuildStage::HeightmapDisplaced || t.generation() != req_gen
            });
            if needs_heightmap_task {
                let decoded_pair = if let Some(enc) = pending.terrain_encoding {
                    TerrainHeightmapSnapshot::from_terrain_rgb_image(image, enc).map(
                        |(snap, range_m)| {
                            let eff_scale = if pending.height_scale > 0.0 {
                                range_m.min(pending.height_scale.max(range_m * 0.25))
                            } else {
                                range_m
                            };
                            (snap, eff_scale.clamp(1.0, 4_000.0))
                        },
                    )
                } else {
                    TerrainHeightmapSnapshot::from_image(image).map(|s| (s, pending.height_scale))
                };
                let Some((snapshot, effective_height_scale)) = decoded_pair else {
                    continue;
                };
                let spec = TerrainMeshBuildSpec::new_gis_terrain(
                    pending.width,
                    pending.depth,
                    target_subs,
                    MAX_GIS_TERRAIN_SUBDIVISIONS,
                    effective_height_scale,
                    Some(snapshot),
                    pending.provider,
                    pending.preset_id.as_deref(),
                    &pending.local_flatten_zones,
                );
                let mut new_task =
                    TerrainAsyncBuildTask::spawn(spec, TerrainBuildStage::HeightmapDisplaced, cfg)
                        .with_generation(req_gen);
                let is_sliced = !new_task.is_background_threaded();
                let (used_verts, built_opt) = new_task.poll_with_budget(share_for_slice);
                if is_sliced && used_verts > 0 {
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
                        pending.slot,
                        &pending.node_id,
                        &pending.mesh_handle,
                        built,
                        aabb_opt.as_deref_mut(),
                        world_affine,
                        &mut mesh_assets,
                        params.visual_registry.as_deref_mut(),
                        params.shading.as_deref_mut(),
                        params.ao_bake_cache.as_deref_mut(),
                    ) {
                        pending.current_subdivisions = applied_subs;
                        pending.mesh_revision = pending.mesh_revision.wrapping_add(1);
                        pending.applied_heightmap = true;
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
                let (used_verts, built_opt) = task.poll_with_budget(share_for_slice);
                if is_sliced && used_verts > 0 {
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
                        pending.slot,
                        &pending.node_id,
                        &pending.mesh_handle,
                        built,
                        aabb_opt.as_deref_mut(),
                        world_affine,
                        &mut mesh_assets,
                        params.visual_registry.as_deref_mut(),
                        params.shading.as_deref_mut(),
                        params.ao_bake_cache.as_deref_mut(),
                    ) {
                        pending.current_subdivisions = applied_subs;
                        pending.mesh_revision = pending.mesh_revision.wrapping_add(1);
                        pending.applied_heightmap = true;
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
            let spec = TerrainMeshBuildSpec::new_gis_terrain(
                pending.width,
                pending.depth,
                target_subs,
                MAX_GIS_TERRAIN_SUBDIVISIONS,
                pending.height_scale,
                None,
                pending.provider,
                pending.preset_id.as_deref(),
                &pending.local_flatten_zones,
            );
            let mut new_task =
                TerrainAsyncBuildTask::spawn(spec, TerrainBuildStage::ProceduralHighRes, cfg)
                    .with_generation(req_gen);
            let is_sliced = !new_task.is_background_threaded();
            let (used_verts, built_opt) = new_task.poll_with_budget(share_for_slice);
            if is_sliced && used_verts > 0 {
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
                    pending.slot,
                    &pending.node_id,
                    &pending.mesh_handle,
                    built,
                    aabb_opt.as_deref_mut(),
                    world_affine,
                    &mut mesh_assets,
                    params.visual_registry.as_deref_mut(),
                    params.shading.as_deref_mut(),
                    params.ao_bake_cache.as_deref_mut(),
                ) {
                    pending.current_subdivisions = applied_subs;
                    pending.mesh_revision = pending.mesh_revision.wrapping_add(1);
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
            let (used_verts, built_opt) = task.poll_with_budget(share_for_slice);
            if is_sliced && used_verts > 0 {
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
                    pending.slot,
                    &pending.node_id,
                    &pending.mesh_handle,
                    built,
                    aabb_opt.as_deref_mut(),
                    world_affine,
                    &mut mesh_assets,
                    params.visual_registry.as_deref_mut(),
                    params.shading.as_deref_mut(),
                    params.ao_bake_cache.as_deref_mut(),
                ) {
                    pending.current_subdivisions = applied_subs;
                    pending.mesh_revision = pending.mesh_revision.wrapping_add(1);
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
        bs.advance_gis_cursor(sliced_steps);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gis_terrain_caps_subdivisions_and_flattens_polygon_zone_with_skirt() {
        let zone = TwinTerrainFlattenZone {
            id: "pad-1".to_owned(),
            name: "Building Pad".to_owned(),
            polygon: vec![
                [-10.0, 0.0, -10.0],
                [10.0, 0.0, -10.0],
                [10.0, 0.0, 10.0],
                [-10.0, 0.0, 10.0],
            ],
            height_offset: 6.5,
        };
        let mesh = build_gis_terrain_mesh(
            100.0,
            100.0,
            512, // must clamp to MAX_GIS_TERRAIN_SUBDIVISIONS (128)
            None,
            24.0,
            TwinGisTerrainProvider::CesiumTerrain,
            &[zone],
        );
        assert_eq!(
            mesh.count_vertices(),
            ((MAX_GIS_TERRAIN_SUBDIVISIONS + 1) * (MAX_GIS_TERRAIN_SUBDIVISIONS + 1)) as usize
        );

        let positions = mesh
            .attribute(Mesh::ATTRIBUTE_POSITION)
            .expect("positions attribute");
        if let bevy::mesh::VertexAttributeValues::Float32x3(pts) = positions {
            let center_pt = pts
                .iter()
                .find(|p| p[0].abs() < 1.0 && p[2].abs() < 1.0)
                .expect("center vertex");
            assert!(
                (center_pt[1] - 6.5).abs() < 1e-4,
                "expected center flattened to 6.5, got {}",
                center_pt[1]
            );
        } else {
            panic!("unexpected position attribute format");
        }
    }

    #[test]
    fn gis_terrain_blends_exterior_skirt_when_height_offset_is_zero() {
        let zone = TwinTerrainFlattenZone {
            id: "pad-zero".to_owned(),
            name: "Zero Pad".to_owned(),
            polygon: vec![
                [-10.0, 0.0, -10.0],
                [10.0, 0.0, -10.0],
                [10.0, 0.0, 10.0],
                [-10.0, 0.0, 10.0],
            ],
            height_offset: 0.0,
        };
        let mesh_flat = build_gis_terrain_mesh(
            80.0,
            80.0,
            80, // 1.0m vertex spacing
            None,
            40.0,
            TwinGisTerrainProvider::CesiumTerrain,
            &[zone],
        );
        let mesh_unflat = build_gis_terrain_mesh(
            80.0,
            80.0,
            80,
            None,
            40.0,
            TwinGisTerrainProvider::CesiumTerrain,
            &[],
        );

        let (
            Some(bevy::mesh::VertexAttributeValues::Float32x3(pts_flat)),
            Some(bevy::mesh::VertexAttributeValues::Float32x3(pts_unflat)),
        ) = (
            mesh_flat.attribute(Mesh::ATTRIBUTE_POSITION),
            mesh_unflat.attribute(Mesh::ATTRIBUTE_POSITION),
        )
        else {
            panic!("expected Float32x3 positions");
        };

        // Pick a vertex 1.0m outside the polygon edge (within 2.5m smoothstep skirt), e.g. x=11.0, z=0.0
        let (idx, _) = pts_unflat
            .iter()
            .enumerate()
            .find(|(_, p)| (p[0] - 11.0).abs() < 1e-4 && p[2].abs() < 1e-4)
            .expect("skirt vertex at (11, 0)");
        let base_y = pts_unflat[idx][1];
        let blended_y = pts_flat[idx][1];
        assert!(base_y > 0.1, "expected positive base relief, got {base_y}");
        assert!(
            blended_y > 0.0 && blended_y < base_y * 0.9,
            "expected exterior 2.5m skirt smoothstep blend toward 0.0 (base={base_y}, got={blended_y})"
        );
    }

    #[test]
    fn gis_terrain_async_preview_upgrades_regional_preset_and_late_heightmap() {
        use bevy::platform::collections::HashMap;

        use bevy::{
            asset::{RenderAssetUsages, io::memory::Dir},
            camera::visibility::RenderLayers,
            mesh::VertexAttributeValues,
        };
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        use crate::materials::terrain::TerrainAsyncMode;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::gis::GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 500,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.insert_resource(BinaryAssetHub::with_dir(Dir::default()));

        let mut node = TwinSceneNode {
            id: "gis-trn-async".to_owned(),
            kind: TwinNodeKind::GisTerrain,
            scale: [300.0, 30.0, 260.0],
            payload: Some(TwinNodePayload::GisTerrain {
                provider: TwinGisTerrainProvider::Preset,
                preset_id: Some("Hangzhou-Terrain".to_owned()),
                url: Some("gis/hangzhou_dem.png".to_owned()),
                asset_id: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("subdivisions".to_owned(), TwinPropValue::Int(64));

        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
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
                                node: &node,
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
                            assert_eq!(spawn_gis_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                        });
                    });
                });
            });
        app.world_mut().flush();

        let entity = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-trn-async")
            .and_then(|r| r.root_entity)
            .expect("gis terrain entity");

        // Frame 0 starts with instant 16x16 coarse preview (289 vertices).
        assert_eq!(
            app.world()
                .entity(entity)
                .get::<PendingGisTerrain>()
                .expect("pending")
                .current_subdivisions,
            DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS
        );

        // Step frame-sliced procedural regional preset upgrade to 64x64 while heightmap is absent.
        let mut frames = 0_usize;
        while app
            .world()
            .entity(entity)
            .get::<PendingGisTerrain>()
            .expect("pending")
            .current_subdivisions
            < 64
        {
            frames += 1;
            assert!(frames < 50, "frame-sliced GIS preset upgrade timed out");
            app.update();
        }
        assert!(frames >= 3);

        let expected_regional = build_gis_terrain_mesh_with_preset(
            300.0,
            260.0,
            64,
            None,
            30.0,
            TwinGisTerrainProvider::Preset,
            Some("Hangzhou-Terrain"),
            &[],
        );
        {
            let pending = app
                .world()
                .entity(entity)
                .get::<PendingGisTerrain>()
                .expect("pending");
            assert!(!pending.applied_heightmap);
            let current_mesh = app
                .world()
                .resource::<Assets<Mesh>>()
                .get(&pending.mesh_handle)
                .expect("mesh");
            assert_eq!(
                current_mesh.attribute(Mesh::ATTRIBUTE_POSITION),
                expected_regional.attribute(Mesh::ATTRIBUTE_POSITION)
            );
        }

        // Switch to native BackgroundThreads (falls back to FrameSliced on wasm32) and ingest DEM heightmap.
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 2048,
            mode: TerrainAsyncMode::BackgroundThreads,
        });
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                let mut pending_rgba = HashMap::new();
                pending_rgba.insert(
                    "gis/hangzhou_dem.png".to_owned(),
                    (4, 4, vec![128_u8; 4 * 4 * 4]),
                );
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !app
            .world()
            .entity(entity)
            .get::<PendingGisTerrain>()
            .expect("pending")
            .applied_heightmap
        {
            assert!(
                std::time::Instant::now() < deadline,
                "GIS heightmap background upgrade timed out"
            );
            app.update();
            std::thread::sleep(std::time::Duration::from_millis(1));
        }

        let pending = app
            .world()
            .entity(entity)
            .get::<PendingGisTerrain>()
            .expect("pending");
        assert!(pending.applied_heightmap);
        assert!(pending.mesh_revision >= 3);
        let displaced_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&pending.mesh_handle)
            .expect("displaced mesh");
        let Some(VertexAttributeValues::Float32x3(pts)) =
            displaced_mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing GIS terrain positions");
        };
        let expected_y = (128.0_f32 / 255.0) * 30.0;
        assert!(
            (pts[0][1] - expected_y).abs() < 0.05,
            "expected ~{expected_y}m from 128/255 heightmap, got {}",
            pts[0][1]
        );

        // Now test mid-flight mark_dirty_for_rebuild() superseding an in-flight FrameSliced GIS task.
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 250,
            mode: TerrainAsyncMode::FrameSliced,
        });
        {
            let mut emut = app.world_mut().entity_mut(entity);
            let mut p = emut.get_mut::<PendingGisTerrain>().expect("pending");
            p.height_scale = 10.0;
            p.mark_dirty_for_rebuild();
        }
        // Step 1 tick so generation-1 HeightmapDisplaced task is mid-flight, then immediately supersede with 60.0m!
        app.update();
        {
            let task = app
                .world()
                .entity(entity)
                .get::<TerrainAsyncBuildTask>()
                .expect("mid-flight GIS task");
            assert_eq!(task.generation(), 1);
        }
        {
            let mut emut = app.world_mut().entity_mut(entity);
            let mut p = emut.get_mut::<PendingGisTerrain>().expect("pending");
            p.height_scale = 60.0;
            p.mark_dirty_for_rebuild();
        }
        let mut rebuild_ticks = 0_usize;
        while !app
            .world()
            .entity(entity)
            .get::<PendingGisTerrain>()
            .expect("pending")
            .applied_heightmap
        {
            rebuild_ticks += 1;
            assert!(rebuild_ticks < 60, "GIS mid-flight dirty rebuild timed out");
            app.update();
        }
        let rebuilt_handle = app
            .world()
            .entity(entity)
            .get::<PendingGisTerrain>()
            .expect("pending")
            .mesh_handle
            .clone();
        let rebuilt_mesh = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&rebuilt_handle)
            .expect("rebuilt mesh");
        let Some(VertexAttributeValues::Float32x3(rebuilt_pts)) =
            rebuilt_mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing rebuilt GIS positions");
        };
        let expected_rebuilt_y = (128.0_f32 / 255.0) * 60.0;
        assert!(
            (rebuilt_pts[0][1] - expected_rebuilt_y).abs() < 0.05,
            "expected ~{expected_rebuilt_y}m from generation-2 height_scale=60, got {}",
            rebuilt_pts[0][1]
        );
        let _ = RenderAssetUsages::default();
    }

    #[test]
    fn poll_pending_gis_terrain_skips_entities_despawned_in_same_update() {
        use bevy::platform::collections::HashMap;

        use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        use crate::materials::terrain::TerrainAsyncMode;

        #[derive(Resource, Default)]
        struct PendingDespawn(Option<Entity>);

        fn despawn_pending_in_update(
            mut commands: Commands<'_, '_>,
            mut target: ResMut<'_, PendingDespawn>,
        ) {
            if let Some(ent) = target.0.take() {
                commands.entity(ent).despawn();
            }
        }

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::gis::GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<PendingDespawn>();
        app.insert_resource(BinaryAssetHub::with_dir(Dir::default()));
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 250,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.add_systems(
            Update,
            despawn_pending_in_update.before(poll_pending_gis_terrain),
        );

        let mut node = TwinSceneNode {
            id: "gis-trn-despawn".to_owned(),
            kind: TwinNodeKind::GisTerrain,
            scale: [300.0, 30.0, 260.0],
            payload: Some(TwinNodePayload::GisTerrain {
                provider: TwinGisTerrainProvider::Preset,
                preset_id: Some("Hangzhou-Terrain".to_owned()),
                url: None,
                asset_id: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("subdivisions".to_owned(), TwinPropValue::Int(64));

        let doc = TwinSceneDocument {
            nodes: vec![node.clone()],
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
                                node: &node,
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
                            assert_eq!(spawn_gis_terrain_node(&mut ctx), NodeSpawnOutcome::Handled);
                        });
                    });
                });
            });
        app.world_mut().flush();

        let entity = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-trn-despawn")
            .and_then(|r| r.root_entity)
            .expect("gis terrain entity");
        app.world_mut().resource_mut::<PendingDespawn>().0 = Some(entity);

        // Must not panic when despawn runs in Update before `poll_pending_gis_terrain` applies its commands.
        app.update();
        assert!(app.world().get_entity(entity).is_err());
    }

    #[test]
    fn decode_terrain_rgb_height_matches_mapbox_and_terrarium_specs() {
        let mapbox_zero =
            super::decode_terrain_rgb_height(super::TerrainRgbEncoding::Mapbox, 1, 134, 160);
        assert!(
            mapbox_zero.abs() < 0.05,
            "Mapbox (1,134,160) should decode to 0m, got {mapbox_zero}"
        );
        let mapbox_100 =
            super::decode_terrain_rgb_height(super::TerrainRgbEncoding::Mapbox, 1, 138, 136);
        assert!(
            (mapbox_100 - 100.0).abs() < 0.1,
            "Mapbox (1,138,136) should decode to ~100m, got {mapbox_100}"
        );
        let terrarium_zero =
            super::decode_terrain_rgb_height(super::TerrainRgbEncoding::Terrarium, 128, 0, 0);
        assert!(
            terrarium_zero.abs() < 0.05,
            "Terrarium (128,0,0) should decode to 0m, got {terrarium_zero}"
        );
        let terrarium_256 =
            super::decode_terrain_rgb_height(super::TerrainRgbEncoding::Terrarium, 129, 0, 0);
        assert!(
            (terrarium_256 - 256.0).abs() < 0.05,
            "Terrarium (129,0,0) should decode to 256m, got {terrarium_256}"
        );
    }
}
