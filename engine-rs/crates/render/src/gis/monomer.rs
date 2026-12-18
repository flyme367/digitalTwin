//! 3D Tiles polygon monomerization (`单体化`): `earcutr` prism overlays, click/hover registration,
//! `cull` (`cull_precision`), and `flatten` (`height_offset`) (`F10.3`).

use bevy::{
    asset::RenderAssetUsages,
    light::NotShadowCaster,
    mesh::{Indices, PrimitiveTopology},
    prelude::*,
};
use digitaltwin_scene::TwinMonomerZone;

use crate::{
    materials::terrain::point_in_polygon_xz,
    postfx::{
        parse_hex_color,
        quality::{enu_offset_vec3, resolve_world_origin_llh},
    },
    scene3d::{NodeSpawnContext, TwinSceneEntity},
};

/// Component attached to each spawned monomer prism overlay entity under a `Tiles3d` root.
#[derive(Component, Debug, Clone)]
pub struct MonomerZoneEntity {
    /// Canvas slot index.
    pub slot: usize,
    /// Parent `Tiles3d` node ID.
    pub node_id: String,
    /// Unique monomer zone ID (`TwinMonomerZone::id`).
    pub monomer_id: String,
    /// Polygon vertices in local `Tiles3d` XZ coordinates (`[x, y, z]`).
    pub polygon_xz: Vec<[f64; 3]>,
    /// Whether tile meshes inside this polygon should be culled.
    pub cull: bool,
    /// Whether tile meshes inside this polygon should be flattened to `height_offset`.
    pub flatten: bool,
    /// Target elevation offset in meters.
    pub height_offset: f64,
    /// Whether hover highlight modulation is active.
    pub listen_hover: bool,
    /// Culling boundary precision tolerance in meters.
    pub cull_precision: f32,
    /// Base translucent overlay color.
    pub base_color: Color,
    /// Material handle for hover/selection highlight modulation.
    pub material: Handle<StandardMaterial>,
    /// True when this monomer zone is selected.
    pub selected: bool,
    /// True when this monomer zone is hovered.
    pub hovered: bool,
}

/// Marker attached to spawned `Tiles3d` child tile meshes so monomer `cull`/`flatten` can act on them.
#[derive(Component, Debug, Clone)]
pub struct Tiles3dChildMeshMarker {
    /// Canvas slot index.
    pub slot: usize,
    /// Parent `Tiles3d` node ID.
    pub node_id: String,
    /// Original local translation before monomer flattening.
    pub base_local_pos: Vec3,
    /// Original local scale before monomer flattening.
    pub base_local_scale: Vec3,
    /// True when a monomer zone currently culls this tile mesh.
    pub monomer_culled: bool,
}

/// Converts `polygon` (`[lon, lat, alt]` or local ENU `[x, y, z]`) into local XZ coordinates.
#[must_use]
pub fn localize_monomer_polygon(
    polygon: &[[f64; 3]],
    origin_llh: [f64; 3],
    root_world_pos: Vec3,
) -> Vec<[f64; 3]> {
    let looks_geodetic = polygon.iter().any(|p| {
        p[0].is_finite()
            && p[1].is_finite()
            && p[0].abs() <= 180.0
            && p[1].abs() <= 90.0
            && (p[0] - origin_llh[0]).abs() < 2.0
            && (p[1] - origin_llh[1]).abs() < 2.0
            && (origin_llh[0].abs() > 1.0 || origin_llh[1].abs() > 1.0)
    });

    if looks_geodetic {
        polygon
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
                    f64::from(enu.x - root_world_pos.x),
                    f64::from(enu.y - root_world_pos.y),
                    f64::from(enu.z - root_world_pos.z),
                ]
            })
            .collect()
    } else {
        polygon.to_vec()
    }
}

/// Builds an extruded translucent monomer prism [`Mesh`] from `polygon_xz` between `base_y` and `top_y`
/// using `earcutr` (`triangulate_polygon_2d`).
#[must_use]
pub fn build_monomer_prism_mesh(polygon_xz: &[[f64; 3]], base_y: f32, top_y: f32) -> Option<Mesh> {
    if polygon_xz.len() < 3 {
        return None;
    }
    let y0 = if base_y.is_finite() { base_y } else { 0.0 };
    let y1 = if top_y.is_finite() && top_y > y0 + 0.1 {
        top_y
    } else {
        y0 + 8.0
    };

    let mut coords_xy = Vec::with_capacity(polygon_xz.len() * 2);
    for pt in polygon_xz {
        if !pt[0].is_finite() || !pt[2].is_finite() {
            return None;
        }
        coords_xy.push(pt[0]);
        coords_xy.push(pt[2]);
    }
    let tri_indices = super::triangulate_polygon_2d(&coords_xy, &[]).ok()?;
    if tri_indices.len() < 3 {
        return None;
    }

    let n = polygon_xz.len();
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(n * 2 + n * 4);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(n * 2 + n * 4);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(n * 2 + n * 4);
    let mut indices: Vec<u32> = Vec::with_capacity(tri_indices.len() * 2 + n * 6);

    // Top cap vertices (0..n)
    for pt in polygon_xz {
        positions.push([pt[0] as f32, y1, pt[2] as f32]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([pt[0] as f32 * 0.1, pt[2] as f32 * 0.1]);
    }
    for tri in tri_indices.as_chunks::<3>().0 {
        indices.push(tri[0] as u32);
        indices.push(tri[2] as u32);
        indices.push(tri[1] as u32);
    }

    // Bottom cap vertices (n..2n)
    let bot_offset = positions.len() as u32;
    for pt in polygon_xz {
        positions.push([pt[0] as f32, y0, pt[2] as f32]);
        normals.push([0.0, -1.0, 0.0]);
        uvs.push([pt[0] as f32 * 0.1, pt[2] as f32 * 0.1]);
    }
    for tri in tri_indices.as_chunks::<3>().0 {
        indices.push(bot_offset + tri[0] as u32);
        indices.push(bot_offset + tri[1] as u32);
        indices.push(bot_offset + tri[2] as u32);
    }

    // Side walls
    for i in 0..n {
        let a = polygon_xz[i];
        let b = polygon_xz[(i + 1) % n];
        let ax = a[0] as f32;
        let az = a[2] as f32;
        let bx = b[0] as f32;
        let bz = b[2] as f32;
        let edge_len = ((bx - ax).powi(2) + (bz - az).powi(2)).sqrt().max(1e-4);
        let nx = (bz - az) / edge_len;
        let nz = -(bx - ax) / edge_len;
        let base_idx = positions.len() as u32;
        positions.push([ax, y0, az]);
        positions.push([bx, y0, bz]);
        positions.push([bx, y1, bz]);
        positions.push([ax, y1, az]);
        normals.extend_from_slice(&[[nx, 0.0, nz]; 4]);
        uvs.extend_from_slice(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]);
        indices.extend_from_slice(&[
            base_idx,
            base_idx + 1,
            base_idx + 2,
            base_idx,
            base_idx + 2,
            base_idx + 3,
        ]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    Some(mesh)
}

/// Spawns `TwinMonomerZone` overlays as children of a `Tiles3d` root entity and registers
/// each monomer ID in [`crate::registry::NodeVisualRegistry`].
pub fn spawn_monomer_zones_for_tiles3d(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    root_entity: Entity,
    monomers: &[TwinMonomerZone],
    height_hint: f32,
) {
    if monomers.is_empty() {
        return;
    }
    let origin = resolve_world_origin_llh(&ctx.twin_doc.scene_settings.world_origin);
    let safe_h = if height_hint.is_finite() {
        height_hint.clamp(3.0, 200.0)
    } else {
        12.0
    };

    for zone in monomers {
        let local_poly =
            localize_monomer_polygon(&zone.polygon, origin, ctx.world_transform.translation);
        let base_y = if zone.height_offset.is_finite() {
            zone.height_offset as f32
        } else {
            0.0
        };
        let Some(mesh) = build_monomer_prism_mesh(&local_poly, base_y, base_y + safe_h) else {
            continue;
        };
        let parsed = parse_hex_color(&zone.overlay_color).unwrap_or(Color::srgb(0.22, 0.74, 0.97));
        let s = parsed.to_srgba();
        let base_color = Color::srgba(s.red, s.green, s.blue, 0.32);

        let mut mat = StandardMaterial {
            base_color,
            alpha_mode: AlphaMode::Blend,
            double_sided: true,
            cull_mode: None,
            perceptual_roughness: 0.45,
            ..default()
        };
        if ctx.selected {
            mat.emissive = LinearRgba::rgb(0.06, 0.35, 0.72);
        } else if ctx.hovered && zone.listen_hover {
            mat.emissive = LinearRgba::rgb(0.04, 0.22, 0.45);
        }

        let mat_handle = ctx.materials.add(mat);
        let mesh_handle = ctx.meshes.add(mesh);

        let child_entity = ctx
            .commands
            .spawn((
                Mesh3d(mesh_handle),
                MeshMaterial3d(mat_handle.clone()),
                Transform::IDENTITY,
                Visibility::Inherited,
                ctx.render_layer.clone(),
                NotShadowCaster,
                TwinSceneEntity {
                    slot: ctx.slot,
                    layer_id: ctx.node.id.clone(),
                    is_root: false,
                },
                MonomerZoneEntity {
                    slot: ctx.slot,
                    node_id: ctx.node.id.clone(),
                    monomer_id: zone.id.clone(),
                    polygon_xz: local_poly,
                    cull: zone.cull,
                    flatten: zone.flatten,
                    height_offset: zone.height_offset,
                    listen_hover: zone.listen_hover,
                    cull_precision: zone.cull_precision.clamp(0.05, 50.0),
                    base_color,
                    material: mat_handle.clone(),
                    selected: ctx.selected,
                    hovered: ctx.hovered,
                },
                ChildOf(root_entity),
            ))
            .id();

        ctx.visual_registry
            .register_child(ctx.slot, &ctx.node.id, child_entity);
        ctx.visual_registry
            .register_material(ctx.slot, &ctx.node.id, mat_handle);
        if !zone.id.is_empty() {
            ctx.visual_registry
                .register_monomer_id(ctx.slot, &ctx.node.id, zone.id.clone());
        }
    }
}

fn is_point_near_or_inside_xz(px: f64, pz: f64, polygon: &[[f64; 3]], margin: f64) -> bool {
    if point_in_polygon_xz(px, pz, polygon) {
        return true;
    }
    if margin <= 0.01 || polygon.len() < 2 {
        return false;
    }
    let margin_sq = margin * margin;
    for i in 0..polygon.len() {
        let a = polygon[i];
        let b = polygon[(i + 1) % polygon.len()];
        let abx = b[0] - a[0];
        let abz = b[2] - a[2];
        let len_sq = abx * abx + abz * abz;
        let t = if len_sq > 1e-9 {
            (((px - a[0]) * abx + (pz - a[2]) * abz) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let cx = a[0] + abx * t;
        let cz = a[2] + abz * t;
        let d_sq = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
        if d_sq <= margin_sq {
            return true;
        }
    }
    false
}

/// Applies monomer `cull` (`cull_precision`), `flatten` (`height_offset`), and hover/selection
/// highlight modulation across active `Tiles3d` child meshes.
pub fn update_monomer_overlays(
    mut materials: ResMut<Assets<StandardMaterial>>,
    monomers: Query<&MonomerZoneEntity>,
    mut tile_meshes: Query<
        (&mut Tiles3dChildMeshMarker, &mut Visibility, &mut Transform),
        Without<MonomerZoneEntity>,
    >,
) {
    // Update monomer emissive & alpha highlights even when tile_meshes is empty
    // (e.g. before tiles load or after proxy_entity despawn).
    for zone in &monomers {
        let target_emissive = if zone.selected {
            LinearRgba::rgb(0.12, 0.55, 1.0)
        } else if zone.listen_hover && zone.hovered {
            LinearRgba::rgb(0.05, 0.28, 0.58)
        } else {
            LinearRgba::BLACK
        };
        let base_alpha = zone.base_color.to_srgba().alpha;
        let target_alpha = if zone.selected {
            base_alpha.max(0.55)
        } else if zone.listen_hover && zone.hovered {
            base_alpha.max(0.42)
        } else {
            base_alpha
        };
        if materials.get(&zone.material).is_some_and(|m| {
            m.emissive != target_emissive
                || (m.base_color.to_srgba().alpha - target_alpha).abs() > 1e-4
        }) && let Some(mut mat) = materials.get_mut(&zone.material)
        {
            mat.emissive = target_emissive;
            mat.base_color = mat.base_color.with_alpha(target_alpha);
        }
    }

    if tile_meshes.is_empty() {
        return;
    }

    // Apply cull and flatten onto sibling Tiles3dChildMeshMarker meshes
    for (mut marker, mut vis, mut tf) in &mut tile_meshes {
        let mut culled = false;
        let mut flattened_y: Option<f32> = None;

        for zone in &monomers {
            if zone.slot != marker.slot || zone.node_id != marker.node_id {
                continue;
            }
            let margin = f64::from(zone.cull_precision.clamp(0.05, 50.0)) * 0.25;
            if is_point_near_or_inside_xz(
                f64::from(marker.base_local_pos.x),
                f64::from(marker.base_local_pos.z),
                &zone.polygon_xz,
                margin,
            ) {
                if zone.cull {
                    culled = true;
                }
                if zone.flatten && zone.height_offset.is_finite() {
                    flattened_y = Some(zone.height_offset as f32);
                }
            }
        }

        if culled {
            if !marker.monomer_culled {
                marker.monomer_culled = true;
            }
            if *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
        } else {
            if marker.monomer_culled {
                marker.monomer_culled = false;
                if *vis != Visibility::Inherited {
                    *vis = Visibility::Inherited;
                }
            }
            if let Some(target_y) = flattened_y {
                let target_sy = (marker.base_local_scale.y * 0.05).max(0.02);
                if (tf.translation.y - target_y).abs() > 1e-6 {
                    tf.translation.y = target_y;
                }
                if (tf.scale.y - target_sy).abs() > 1e-6 {
                    tf.scale.y = target_sy;
                }
            } else {
                if (tf.translation.y - marker.base_local_pos.y).abs() > 1e-6 {
                    tf.translation.y = marker.base_local_pos.y;
                }
                if (tf.scale.y - marker.base_local_scale.y).abs() > 1e-6 {
                    tf.scale.y = marker.base_local_scale.y;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triangulates_monomer_prism_and_evaluates_cull_flatten() {
        let poly = vec![
            [-2.0, 0.0, -2.0],
            [2.0, 0.0, -2.0],
            [2.0, 0.0, 2.0],
            [-2.0, 0.0, 2.0],
        ];
        let mesh = build_monomer_prism_mesh(&poly, 0.0, 10.0).expect("valid monomer prism");
        assert!(mesh.count_vertices() >= 24);
        assert!(mesh.indices().expect("indices").len() >= 36);

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, update_monomer_overlays);

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        app.world_mut().spawn(MonomerZoneEntity {
            slot: 0,
            node_id: "tiles-1".to_owned(),
            monomer_id: "bldg-a".to_owned(),
            polygon_xz: poly,
            cull: true,
            flatten: false,
            height_offset: 1.5,
            listen_hover: true,
            cull_precision: 1.0,
            base_color: Color::WHITE,
            material: mat_handle,
            selected: false,
            hovered: true,
        });

        let inside_tile = app
            .world_mut()
            .spawn((
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-1".to_owned(),
                    base_local_pos: Vec3::new(0.5, 2.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Visibility::Inherited,
                Transform::default(),
            ))
            .id();
        let outside_tile = app
            .world_mut()
            .spawn((
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-1".to_owned(),
                    base_local_pos: Vec3::new(15.0, 2.0, 15.0),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Visibility::Inherited,
                Transform::default(),
            ))
            .id();

        app.update();
        assert_eq!(
            *app.world()
                .entity(inside_tile)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world()
                .entity(outside_tile)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
    }

    #[test]
    fn update_monomer_overlays_restores_visibility_and_transform_when_toggled_off() {
        let poly = vec![
            [-2.0, 0.0, -2.0],
            [2.0, 0.0, -2.0],
            [2.0, 0.0, 2.0],
            [-2.0, 0.0, 2.0],
        ];
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, update_monomer_overlays);

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let zone_entity = app
            .world_mut()
            .spawn(MonomerZoneEntity {
                slot: 0,
                node_id: "tiles-1".to_owned(),
                monomer_id: "bldg-b".to_owned(),
                polygon_xz: poly,
                cull: true,
                flatten: false,
                height_offset: 1.5,
                listen_hover: false,
                cull_precision: 1.0,
                base_color: Color::WHITE,
                material: mat_handle,
                selected: false,
                hovered: false,
            })
            .id();

        let tile_entity = app
            .world_mut()
            .spawn((
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-1".to_owned(),
                    base_local_pos: Vec3::new(0.5, 4.25, 0.5),
                    base_local_scale: Vec3::new(1.0, 2.0, 1.0),
                    monomer_culled: false,
                },
                Visibility::Inherited,
                Transform::from_xyz(0.5, 4.25, 0.5).with_scale(Vec3::new(1.0, 2.0, 1.0)),
            ))
            .id();

        // Step 1: cull = true -> Hidden
        app.update();
        assert_eq!(
            *app.world()
                .entity(tile_entity)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );

        // Step 2: cull = false, flatten = true -> Inherited + flattened Y
        {
            let mut ent = app.world_mut().entity_mut(zone_entity);
            let mut z = ent.get_mut::<MonomerZoneEntity>().expect("zone");
            z.cull = false;
            z.flatten = true;
        }
        app.update();
        assert_eq!(
            *app.world()
                .entity(tile_entity)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
        let tf_flat = app
            .world()
            .entity(tile_entity)
            .get::<Transform>()
            .expect("tf");
        assert!((tf_flat.translation.y - 1.5).abs() < 1e-5);
        assert!((tf_flat.scale.y - 0.1).abs() < 1e-5);

        // Step 3: flatten = false -> base_local_pos.y and base_local_scale.y restored
        app.world_mut()
            .entity_mut(zone_entity)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .flatten = false;
        app.update();
        let tf_restored = app
            .world()
            .entity(tile_entity)
            .get::<Transform>()
            .expect("tf");
        assert!((tf_restored.translation.y - 4.25).abs() < 1e-5);
        assert!((tf_restored.scale.y - 2.0).abs() < 1e-5);
    }

    #[test]
    fn update_monomer_overlays_restores_tiles_when_all_monomers_despawned() {
        let poly = vec![
            [-2.0, 0.0, -2.0],
            [2.0, 0.0, -2.0],
            [2.0, 0.0, 2.0],
            [-2.0, 0.0, 2.0],
        ];
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, update_monomer_overlays);

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let zone_entity = app
            .world_mut()
            .spawn(MonomerZoneEntity {
                slot: 0,
                node_id: "tiles-1".to_owned(),
                monomer_id: "bldg-c".to_owned(),
                polygon_xz: poly,
                cull: true,
                flatten: false,
                height_offset: 1.0,
                listen_hover: false,
                cull_precision: 1.0,
                base_color: Color::WHITE,
                material: mat_handle,
                selected: false,
                hovered: false,
            })
            .id();

        let tile_entity = app
            .world_mut()
            .spawn((
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-1".to_owned(),
                    base_local_pos: Vec3::new(0.5, 3.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Visibility::Inherited,
                Transform::from_xyz(0.5, 3.0, 0.5),
            ))
            .id();

        app.update();
        assert_eq!(
            *app.world()
                .entity(tile_entity)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Hidden
        );
        assert!(
            app.world()
                .entity(tile_entity)
                .get::<Tiles3dChildMeshMarker>()
                .expect("marker")
                .monomer_culled
        );

        app.world_mut().entity_mut(zone_entity).despawn();
        app.update();
        assert_eq!(
            *app.world()
                .entity(tile_entity)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited
        );
        assert!(
            !app.world()
                .entity(tile_entity)
                .get::<Tiles3dChildMeshMarker>()
                .expect("marker")
                .monomer_culled
        );
    }

    #[test]
    fn update_monomer_overlays_highlights_selected_and_hovered_without_tile_meshes() {
        let poly = vec![
            [-2.0, 0.0, -2.0],
            [2.0, 0.0, -2.0],
            [2.0, 0.0, 2.0],
            [-2.0, 0.0, 2.0],
        ];
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, update_monomer_overlays);

        let base_color = Color::srgba(0.0, 0.67, 1.0, 0.32);
        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color,
                ..default()
            });

        let zone_entity = app
            .world_mut()
            .spawn(MonomerZoneEntity {
                slot: 0,
                node_id: "tiles-1".to_owned(),
                monomer_id: "mono-1".to_owned(),
                polygon_xz: poly,
                cull: false,
                flatten: true,
                height_offset: 0.0,
                listen_hover: false,
                cull_precision: 1.0,
                base_color,
                material: mat_handle.clone(),
                selected: true,
                hovered: false,
            })
            .id();

        app.update();
        let mat_sel = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handle)
            .expect("mat");
        assert!(
            mat_sel.emissive.blue > 0.5,
            "selected monomer must emit highlight"
        );
        assert!(mat_sel.base_color.to_srgba().alpha >= 0.54);

        // Deselect restores emissive to BLACK and alpha to base_color alpha
        app.world_mut()
            .entity_mut(zone_entity)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .selected = false;
        app.update();
        let mat_clear = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handle)
            .expect("mat");
        assert_eq!(mat_clear.emissive, LinearRgba::BLACK);
        assert!((mat_clear.base_color.to_srgba().alpha - 0.32).abs() < 1e-4);
    }
}
