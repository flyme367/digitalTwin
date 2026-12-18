//! M3.3 GIS Imagery, GIS Terrain, 3D Tiles (`tileset.json` + monomerization), and Vector GIS (`F12`).

pub mod imagery;
pub mod json_mini;
pub mod monomer;
pub mod terrain_gis;
pub mod tiles3d;
pub mod vector_gis;

use bevy::prelude::*;
use digitaltwin_scene::TwinNodeKind;

use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};

pub use imagery::{
    GisImageryTileCache, ImageryDynamicFocusState, PendingImageryTile, camera_altitude_to_zoom,
    enu_to_lon_lat, poll_pending_imagery_tiles, update_dynamic_imagery_camera_focus,
};
pub use monomer::{MonomerZoneEntity, Tiles3dChildMeshMarker, update_monomer_overlays};
pub use terrain_gis::{PendingGisTerrain, poll_pending_gis_terrain};
pub use tiles3d::{
    PendingTiles3d, Tiles3dNodeRuntime, Tiles3dRuntimeCache, Tiles3dRuntimeStats,
    poll_pending_tiles3d, update_tiles3d_lod_and_lighting,
};
pub use vector_gis::{
    GisVectorLabelEntry, GisVectorLabelRegistry, PendingGisVector, poll_pending_gis_vectors,
};

/// Installs the GIS imagery, terrain flattening, 3D Tiles, monomerization, and Vector GIS plugin.
pub struct GisPlugin;

impl Plugin for GisPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<GisImageryTileCache>()
            .init_resource::<Tiles3dRuntimeCache>()
            .init_resource::<Tiles3dRuntimeStats>()
            .init_resource::<GisVectorLabelRegistry>()
            .init_resource::<crate::materials::TerrainAsyncConfig>()
            .init_resource::<crate::materials::TerrainFrameSliceBudgetState>()
            .add_observer(tiles3d::on_tiles3d_world_instance_ready)
            .add_systems(
                Update,
                (
                    imagery::update_dynamic_imagery_camera_focus,
                    imagery::poll_pending_imagery_tiles
                        .after(imagery::update_dynamic_imagery_camera_focus),
                    terrain_gis::poll_pending_gis_terrain,
                    sync_gis_imagery_terrain_draping
                        .after(imagery::poll_pending_imagery_tiles)
                        .after(terrain_gis::poll_pending_gis_terrain),
                    tiles3d::poll_pending_tiles3d,
                    monomer::update_monomer_overlays,
                    tiles3d::update_tiles3d_lod_and_lighting
                        .after(monomer::update_monomer_overlays),
                    vector_gis::poll_pending_gis_vectors,
                ),
            )
            .add_systems(
                PostUpdate,
                tiles3d::record_tiles3d_gpu_only_mesh_telemetry
                    .after(bevy::asset::AssetEventSystems),
            );
    }
}

/// Automatically drapes active `GisImagery` textures onto co-located `GisTerrain` DEM meshes in the same slot
/// (eliminating green DEM occlusion and Y=0 flat-plane Z-fighting) while syncing live selection/hover highlights.
fn sync_gis_imagery_terrain_draping(
    visual_registry: Option<Res<crate::registry::NodeVisualRegistry>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    terrains: Query<&PendingGisTerrain>,
    mut imageries: Query<(&PendingImageryTile, &mut Visibility)>,
) {
    if terrains.is_empty() && imageries.is_empty() {
        return;
    }

    let mut active_drape_slots = std::collections::HashSet::new();
    for terrain in &terrains {
        if terrain.node_visible && terrain.default_material.is_some() {
            active_drape_slots.insert(terrain.slot);
        }
    }

    let mut slot_imagery_tex: std::collections::HashMap<
        usize,
        (Option<Handle<Image>>, Color, AlphaMode),
    > = std::collections::HashMap::new();

    for (img, mut vis) in &mut imageries {
        if !img.layer_visible {
            if *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
            continue;
        }
        if let Some(mat) = materials.get(&img.material) {
            slot_imagery_tex.entry(img.slot).or_insert_with(|| {
                (
                    mat.base_color_texture.clone(),
                    mat.base_color,
                    mat.alpha_mode,
                )
            });
        }
        let target_vis = if active_drape_slots.contains(&img.slot) {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };
        if *vis != target_vis {
            *vis = target_vis;
        }
    }

    for terrain in &terrains {
        let Some(mat_h) = terrain.default_material.as_ref() else {
            continue;
        };
        let live_rim = visual_registry
            .as_deref()
            .and_then(|reg| reg.resolve_live_highlight(terrain.slot, &terrain.node_id))
            .map(|(r, _)| r);
        let target_emissive = live_rim.map(|rim| {
            if rim > 0.8 {
                LinearRgba::rgb(0.05, 0.28, 0.55)
            } else if rim > 0.2 {
                LinearRgba::rgb(0.02, 0.14, 0.30)
            } else {
                LinearRgba::BLACK
            }
        });
        let drape_target = slot_imagery_tex.get(&terrain.slot);
        let Some(cur_mat) = materials.get(mat_h) else {
            continue;
        };
        let emissive_dirty = target_emissive.is_some_and(|e| cur_mat.emissive != e);
        let drape_dirty = match drape_target {
            Some((tex_opt, base_col, alpha_mode)) => {
                cur_mat.base_color_texture != *tex_opt
                    || cur_mat.base_color != *base_col
                    || cur_mat.alpha_mode != *alpha_mode
            }
            None => cur_mat.base_color_texture.is_some(),
        };
        if !emissive_dirty && !drape_dirty {
            continue;
        }
        let Some(mut t_mat) = materials.get_mut(mat_h) else {
            continue;
        };
        if let Some(emissive) = target_emissive
            && t_mat.emissive != emissive
        {
            t_mat.emissive = emissive;
        }
        if let Some((tex_opt, base_col, alpha_mode)) = drape_target {
            if t_mat.base_color_texture != *tex_opt {
                t_mat.base_color_texture = tex_opt.clone();
            }
            if t_mat.base_color != *base_col {
                t_mat.base_color = *base_col;
            }
            if t_mat.alpha_mode != *alpha_mode {
                t_mat.alpha_mode = *alpha_mode;
            }
        } else if t_mat.base_color_texture.is_some() {
            t_mat.base_color_texture = None;
            t_mat.base_color = Color::srgb(0.28, 0.36, 0.28);
            t_mat.alpha_mode = AlphaMode::Opaque;
        }
    }
}

/// Triangulates a flat `[x0, y0, x1, y1, ...]` 2D polygon (with optional `hole_indices`) via `earcutr`.
///
/// # Errors
/// Returns an [`earcutr::Error`] if `coords_xy` cannot be triangulated cleanly.
pub fn triangulate_polygon_2d(
    coords_xy: &[f64],
    hole_indices: &[usize],
) -> Result<Vec<usize>, earcutr::Error> {
    if coords_xy.len() < 6
        || !coords_xy.len().is_multiple_of(2)
        || !coords_xy.iter().all(|v| v.is_finite())
    {
        return Ok(Vec::new());
    }
    earcutr::earcut(coords_xy, hole_indices, 2)
}

/// Spawns `GisImagery`, `GisTerrain`, `Tiles3d`, or `GisVector` nodes into the active Bevy world.
pub fn spawn_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    match ctx.node.kind {
        TwinNodeKind::GisImagery => imagery::spawn_gis_imagery_node(ctx),
        TwinNodeKind::GisTerrain => terrain_gis::spawn_gis_terrain_node(ctx),
        TwinNodeKind::Tiles3d => tiles3d::spawn_tiles3d_node(ctx),
        TwinNodeKind::GisVector => vector_gis::spawn_gis_vector_node(ctx),
        _ => NodeSpawnOutcome::FallbackProxy,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use bevy::camera::visibility::RenderLayers;
    use digitaltwin_scene::{
        TwinGisImageryProvider, TwinGisProjection, TwinGisTerrainProvider, TwinGisVectorFormat,
        TwinMonomerZone, TwinNodeKind, TwinNodePayload, TwinSceneDocument, TwinSceneNode,
        TwinTerrainFlattenZone,
    };

    use super::*;
    use crate::{env::SlotSurfaceModifiers, registry::NodeVisualRegistry};

    #[test]
    fn spawns_all_four_gis_node_kinds_via_gis_plugin() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        let twin_doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();

        let nodes = vec![
            TwinSceneNode {
                id: "img-1".to_owned(),
                kind: TwinNodeKind::GisImagery,
                payload: Some(TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::Preset,
                    preset_id: Some("satellite".to_owned()),
                    url_template: None,
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 18,
                    level0_tiles_x: 1,
                    level0_tiles_y: 1,
                    west_deg: -180.0,
                    south_deg: -85.0,
                    east_deg: 180.0,
                    north_deg: 85.0,
                    opacity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    saturation: 1.0,
                    is_test_imagery: false,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "trn-1".to_owned(),
                kind: TwinNodeKind::GisTerrain,
                payload: Some(TwinNodePayload::GisTerrain {
                    provider: TwinGisTerrainProvider::CesiumTerrain,
                    preset_id: Some("world".to_owned()),
                    url: None,
                    asset_id: None,
                    flatten_zones: vec![TwinTerrainFlattenZone {
                        id: "fz-1".to_owned(),
                        name: "Flat".to_owned(),
                        polygon: vec![
                            [-5.0, 0.0, -5.0],
                            [5.0, 0.0, -5.0],
                            [5.0, 0.0, 5.0],
                            [-5.0, 0.0, 5.0],
                        ],
                        height_offset: 3.0,
                    }],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "tiles-1".to_owned(),
                kind: TwinNodeKind::Tiles3d,
                payload: Some(TwinNodePayload::Tiles3d {
                    tileset_url: "/kits/assets/tileset.json".to_owned(),
                    lon_offset: 0.0,
                    lat_offset: 0.0,
                    height_offset: 0.0,
                    opacity: 1.0,
                    exposure: 1.0,
                    independent_lighting: false,
                    env_intensity: 1.0,
                    sun_intensity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    value: 1.0,
                    saturation: 1.0,
                    skip_levels: true,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    image_roughness: 16.0,
                    cache_mb: 256,
                    color_rules: Vec::new(),
                    monomers: vec![TwinMonomerZone {
                        id: "mono-1".to_owned(),
                        name: "Bldg 1".to_owned(),
                        polygon: vec![
                            [-2.0, 0.0, -2.0],
                            [2.0, 0.0, -2.0],
                            [2.0, 0.0, 2.0],
                            [-2.0, 0.0, 2.0],
                        ],
                        ..TwinMonomerZone::default()
                    }],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "vec-1".to_owned(),
                kind: TwinNodeKind::GisVector,
                payload: Some(TwinNodePayload::GisVector {
                    format: TwinGisVectorFormat::GeoJson,
                    url: "/kits/assets/sample.geojson".to_owned(),
                    overlay_color: "#38bdf8".to_owned(),
                    clickable: true,
                    selected_color: "#facc15".to_owned(),
                    decimal_precision: 6,
                    height_property: Some("height".to_owned()),
                    show_label: true,
                    label_template: Some("{name}".to_owned()),
                    disable_depth_test: false,
                    extrude_scale: 1.0,
                }),
                ..TwinSceneNode::default()
            },
        ];

        for node in &nodes {
            let outcome = app.world_mut().resource_scope(
                |world, mut visual_registry: Mut<NodeVisualRegistry>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                let mut commands = world.commands();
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
                                let out = spawn_node(&mut ctx);
                                commands.spawn_empty().despawn(); // flush not needed, world.flush below
                                out
                            },
                        )
                    })
                },
            );
            assert_eq!(outcome, NodeSpawnOutcome::Handled);
        }

        app.update();

        let reg = app.world().resource::<NodeVisualRegistry>();
        for id in ["img-1", "trn-1", "tiles-1", "vec-1"] {
            let rec = reg.get(0, id).expect("node registered in visual registry");
            assert!(rec.root_entity.is_some());
            assert!(rec.world_bounds.is_some());
        }
        assert_eq!(
            reg.get(0, "tiles-1").expect("tiles3d").monomer_ids,
            vec!["mono-1".to_owned()]
        );
    }

    #[test]
    fn gis_plugin_lod_hides_leaf_at_far_distance_with_non_culling_monomer_zone() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        app.world_mut().spawn((
            Camera3d::default(),
            Projection::Perspective(PerspectiveProjection::default()),
            GlobalTransform::from_xyz(0.0, 0.0, 10_000.0),
        ));

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        app.world_mut().spawn(MonomerZoneEntity {
            slot: 0,
            node_id: "tiles-lod-mono".to_owned(),
            monomer_id: "zone-1".to_owned(),
            polygon_xz: vec![
                [-2.0, 0.0, -2.0],
                [2.0, 0.0, -2.0],
                [2.0, 0.0, 2.0],
                [-2.0, 0.0, 2.0],
            ],
            cull: false,
            flatten: false,
            height_offset: 0.0,
            listen_hover: false,
            cull_precision: 1.0,
            base_color: Color::WHITE,
            material: mat_handle,
            selected: false,
            hovered: false,
        });

        let coarse = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    geometric_error: 32.0,
                    depth: 0,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: false,
                },
            ))
            .id();
        let leaf = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    geometric_error: 0.0,
                    depth: 1,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ))
            .id();

        app.update();

        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "coarse tile must remain Inherited at 10,000 m when monomer cull is false"
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden,
            "leaf tile must remain Hidden by LOD at 10,000 m even when monomer cull is false"
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            1
        );
    }

    #[test]
    fn gis_plugin_monomer_cull_toggle_composes_with_lod_at_far_and_near_distances() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        let cam = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Projection::Perspective(PerspectiveProjection::default()),
                GlobalTransform::from_xyz(0.0, 0.0, 10_000.0),
            ))
            .id();

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let zone = app
            .world_mut()
            .spawn(MonomerZoneEntity {
                slot: 0,
                node_id: "tiles-compose".to_owned(),
                monomer_id: "zone-compose".to_owned(),
                polygon_xz: vec![
                    [-2.0, 0.0, -2.0],
                    [2.0, 0.0, -2.0],
                    [2.0, 0.0, 2.0],
                    [-2.0, 0.0, 2.0],
                ],
                cull: true,
                flatten: false,
                height_offset: 0.0,
                listen_hover: false,
                cull_precision: 1.0,
                base_color: Color::WHITE,
                material: mat_handle,
                selected: false,
                hovered: false,
            })
            .id();

        let coarse = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    geometric_error: 32.0,
                    depth: 0,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: false,
                },
            ))
            .id();
        let leaf = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    geometric_error: 0.0,
                    depth: 1,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ))
            .id();

        // Far distance, cull = true: both coarse and leaf hidden; 0 active draw calls
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            0
        );

        // Far distance, cull = false: coarse toggles Hidden -> Inherited, leaf stays Hidden by LOD
        app.world_mut()
            .entity_mut(zone)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .cull = false;
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "coarse must restore to Inherited at far distance when cull toggles off"
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden,
            "leaf must stay Hidden by LOD at far distance when cull toggles off"
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            1
        );

        // Near distance (20 m), cull = true: both hidden again
        *app.world_mut()
            .entity_mut(cam)
            .get_mut::<GlobalTransform>()
            .expect("cam tf") = GlobalTransform::from_xyz(0.0, 0.0, 20.0);
        app.world_mut()
            .entity_mut(zone)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .cull = true;
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            0
        );

        // Near distance (20 m), cull = false: leaf toggles Hidden -> Inherited, coarse stays Hidden by LOD
        app.world_mut()
            .entity_mut(zone)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .cull = false;
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden,
            "coarse must stay Hidden by LOD at near distance when cull toggles off"
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "leaf must restore to Inherited at near distance when cull toggles off"
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            1
        );
    }

    #[test]
    fn sync_gis_imagery_terrain_draping_skips_get_mut_on_idle_frames() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), GisPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<Image>()
            .init_resource::<NodeVisualRegistry>();

        let twin_doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();
        let nodes = [
            TwinSceneNode {
                id: "img-drape".to_owned(),
                kind: TwinNodeKind::GisImagery,
                payload: Some(TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::Preset,
                    preset_id: Some("satellite".to_owned()),
                    url_template: None,
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 18,
                    level0_tiles_x: 1,
                    level0_tiles_y: 1,
                    west_deg: -180.0,
                    south_deg: -85.0,
                    east_deg: 180.0,
                    north_deg: 85.0,
                    opacity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    saturation: 1.0,
                    is_test_imagery: false,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "trn-drape".to_owned(),
                kind: TwinNodeKind::GisTerrain,
                payload: Some(TwinNodePayload::GisTerrain {
                    provider: TwinGisTerrainProvider::CesiumTerrain,
                    preset_id: Some("world".to_owned()),
                    url: None,
                    asset_id: None,
                    flatten_zones: Vec::new(),
                }),
                ..TwinSceneNode::default()
            },
        ];

        for node in &nodes {
            let outcome = app.world_mut().resource_scope(
                |world, mut visual_registry: Mut<NodeVisualRegistry>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                let mut commands = world.commands();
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
                                spawn_node(&mut ctx)
                            },
                        )
                    })
                },
            );
            assert_eq!(outcome, NodeSpawnOutcome::Handled);
            app.world_mut().flush();
        }

        // Tick 1 + 2: poll imagery/terrain and apply initial draping onto terrain material.
        app.update();
        app.update();

        let terrain_mat_id = {
            let mut q = app.world_mut().query::<&PendingGisTerrain>();
            q.iter(app.world())
                .find_map(|t| t.default_material.as_ref().map(Handle::id))
                .expect("terrain default_material")
        };
        assert!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(terrain_mat_id)
                .expect("terrain mat")
                .base_color_texture
                .is_some(),
            "imagery texture must be draped onto co-located terrain"
        );

        // Advance cursor past initial setup events, then verify an idle tick emits ZERO Modified events.
        let mut cursor = app
            .world()
            .resource::<Messages<AssetEvent<StandardMaterial>>>()
            .get_cursor();
        let _ = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .count();

        app.update();
        let idle_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == terrain_mat_id));
        assert!(
            !idle_modified,
            "idle GIS draping frame must not emit AssetEvent::Modified for unchanged terrain material"
        );
    }
}
