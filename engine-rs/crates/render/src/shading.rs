//! WebGPU/WebGL2-portable viewport shading (`Rendered`, `Solid`, `Wireframe`) (`F2.4`).
//!
//! Bevy's built-in `WireframePlugin` is native-only (DX12/Vulkan/Metal) and unsupported on
//! WebGPU/WebGL2, so `Wireframe` mode swaps `TriangleList` `Mesh3d` handles to cached
//! `PrimitiveTopology::LineList` edge meshes while preserving original mesh and material handles
//! in [`ShadingOverrideBackup`] for lossless restoration back to `Rendered`.

use bevy::{
    asset::{AssetId, RenderAssetUsages},
    ecs::system::SystemParam,
    mesh::{Indices, PrimitiveTopology, VertexAttributeValues},
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::Face,
};
use digitaltwin_scene::TwinViewportShading;

use crate::{
    env::{BirdAgentEntity, LocalizedCloudMaterial, ProceduralSkyDome, WeatherParticleEntity},
    materials::{
        PbrExtendedMaterial, PendingPbrExtUpgrade,
        water::{WaterExtendedMaterial, WaterSurfaceRuntime},
    },
    models::ClippableStandardMaterial,
    scene3d::{TwinGridEntity, TwinSceneEntity},
};

const MAX_SLOTS: usize = 32;

/// Per-slot viewport shading mode and shared clay/wireframe material & edge-mesh caches.
#[derive(Resource, Debug)]
pub struct SlotViewportShading {
    modes: [TwinViewportShading; MAX_SLOTS],
    solid_front_mat: Option<Handle<StandardMaterial>>,
    solid_back_mat: Option<Handle<StandardMaterial>>,
    solid_double_mat: Option<Handle<StandardMaterial>>,
    wireframe_mat: Option<Handle<StandardMaterial>>,
    wireframe_mesh_cache: HashMap<AssetId<Mesh>, Option<Handle<Mesh>>>,
}

impl Default for SlotViewportShading {
    fn default() -> Self {
        Self {
            modes: [TwinViewportShading::Rendered; MAX_SLOTS],
            solid_front_mat: None,
            solid_back_mat: None,
            solid_double_mat: None,
            wireframe_mat: None,
            wireframe_mesh_cache: HashMap::new(),
        }
    }
}

impl SlotViewportShading {
    /// Sets the active viewport shading mode for `slot`.
    pub fn set_slot_mode(&mut self, slot: usize, mode: TwinViewportShading) {
        if let Some(entry) = self.modes.get_mut(slot) {
            *entry = mode;
        }
    }

    /// Returns the desired viewport shading mode for `slot` (defaults to `Rendered`).
    #[must_use]
    pub fn slot_mode(&self, slot: usize) -> TwinViewportShading {
        self.modes
            .get(slot)
            .copied()
            .unwrap_or(TwinViewportShading::Rendered)
    }

    /// Resets `slot` back to [`TwinViewportShading::Rendered`] on canvas close.
    pub fn clear_slot(&mut self, slot: usize) {
        if let Some(entry) = self.modes.get_mut(slot) {
            *entry = TwinViewportShading::Rendered;
        }
    }

    /// Returns `true` if every slot is currently set to [`TwinViewportShading::Rendered`].
    #[must_use]
    pub fn all_slots_rendered(&self) -> bool {
        self.modes
            .iter()
            .all(|&mode| mode == TwinViewportShading::Rendered)
    }

    /// Invalidates any cached `LineList` wireframe edge mesh for `mesh_id` after an in-place
    /// mesh upgrade (e.g. asynchronous terrain synthesis or deferred heightmap displacement).
    pub fn invalidate_wireframe_cache(&mut self, mesh_id: AssetId<Mesh>) {
        self.wireframe_mesh_cache.remove(&mesh_id);
    }

    /// Returns `true` if `mesh_id` currently has an entry in the wireframe edge-mesh cache.
    #[must_use]
    pub fn has_cached_wireframe(&self, mesh_id: AssetId<Mesh>) -> bool {
        self.wireframe_mesh_cache.contains_key(&mesh_id)
    }

    fn ensure_solid_material(
        &mut self,
        materials: &mut Assets<StandardMaterial>,
        cull_mode: Option<Face>,
        double_sided: bool,
    ) -> Handle<StandardMaterial> {
        let effective_cull = if double_sided { None } else { cull_mode };
        let slot_handle = match effective_cull {
            None => &mut self.solid_double_mat,
            Some(Face::Front) => &mut self.solid_front_mat,
            Some(Face::Back) => &mut self.solid_back_mat,
        };
        if let Some(handle) = slot_handle.as_ref()
            && materials.get(handle).is_some()
        {
            return handle.clone();
        }
        let handle = materials.add(StandardMaterial {
            base_color: Color::srgb(0.72, 0.75, 0.79),
            perceptual_roughness: 0.78,
            metallic: 0.05,
            reflectance: 0.35,
            double_sided: effective_cull.is_none(),
            cull_mode: effective_cull,
            ..default()
        });
        *slot_handle = Some(handle.clone());
        handle
    }

    fn ensure_wireframe_material(
        &mut self,
        materials: &mut Assets<StandardMaterial>,
    ) -> Handle<StandardMaterial> {
        if let Some(handle) = self.wireframe_mat.as_ref()
            && materials.get(handle).is_some()
        {
            return handle.clone();
        }
        let handle = materials.add(StandardMaterial {
            base_color: Color::srgb(0.32, 0.82, 1.0),
            unlit: true,
            cull_mode: None,
            ..default()
        });
        self.wireframe_mat = Some(handle.clone());
        handle
    }

    fn get_or_build_wireframe_mesh(
        &mut self,
        src_handle: &Handle<Mesh>,
        meshes: &mut Assets<Mesh>,
    ) -> Option<Handle<Mesh>> {
        let id = src_handle.id();
        if let Some(cached) = self.wireframe_mesh_cache.get(&id) {
            match cached {
                Some(handle) if meshes.get(handle).is_some() => return Some(handle.clone()),
                None => return None,
                Some(_) => {}
            }
        }
        let src = meshes.get(src_handle)?;
        let built = build_wireframe_edges_mesh(src).map(|m| meshes.add(m));
        self.wireframe_mesh_cache.insert(id, built.clone());
        built
    }
}

/// Preserved original material handle before applying a viewport shading override.
#[derive(Debug, Clone)]
pub enum ShadingOriginalMaterial {
    Standard(Handle<StandardMaterial>),
    PbrExt(Handle<PbrExtendedMaterial>),
    WaterExt(Handle<WaterExtendedMaterial>),
    Clippable(Handle<ClippableStandardMaterial>),
}

/// Per-entity backup storing the original mesh and material handles for lossless restoration.
#[derive(Component, Debug, Clone)]
pub struct ShadingOverrideBackup {
    /// Shading mode currently applied on this entity (`Solid` or `Wireframe`).
    pub applied_mode: TwinViewportShading,
    /// Original triangle mesh handle when overridden by a `LineList` wireframe mesh.
    pub original_mesh: Option<Handle<Mesh>>,
    /// Original material handle preserved across `Solid`/`Wireframe` toggles.
    pub original_material: ShadingOriginalMaterial,
}

/// Extracts a deduplicated `PrimitiveTopology::LineList` edge mesh from a `TriangleList` mesh.
///
/// Returns `None` for non-`TriangleList` topologies (such as `ParametricLine` or frustum overlays),
/// meshes missing `ATTRIBUTE_POSITION`, or meshes with zero valid triangle edges.
#[must_use]
pub fn build_wireframe_edges_mesh(src: &Mesh) -> Option<Mesh> {
    if src.primitive_topology() != PrimitiveTopology::TriangleList {
        return None;
    }
    let Ok(VertexAttributeValues::Float32x3(positions)) =
        src.try_attribute(Mesh::ATTRIBUTE_POSITION)
    else {
        return None;
    };
    let vert_count = positions.len();
    if vert_count < 3 {
        return None;
    }

    let mut seen_edges: HashSet<(u32, u32)> = HashSet::new();
    let mut edge_indices: Vec<u32> = Vec::new();
    let mut push_tri = |a: u32, b: u32, c: u32| {
        let limit = u32::try_from(vert_count).unwrap_or(u32::MAX);
        if a >= limit || b >= limit || c >= limit {
            return;
        }
        for (u, v) in [(a, b), (b, c), (c, a)] {
            if u == v {
                continue;
            }
            let key = if u < v { (u, v) } else { (v, u) };
            if seen_edges.insert(key) {
                edge_indices.push(u);
                edge_indices.push(v);
            }
        }
    };

    match src.try_indices() {
        Ok(Indices::U16(indices)) => {
            for &tri in indices.as_chunks::<3>().0 {
                push_tri(u32::from(tri[0]), u32::from(tri[1]), u32::from(tri[2]));
            }
        }
        Ok(Indices::U32(indices)) => {
            for &tri in indices.as_chunks::<3>().0 {
                push_tri(tri[0], tri[1], tri[2]);
            }
        }
        Err(_) => {
            let tri_count = vert_count / 3;
            for t in 0..tri_count {
                let base = (t * 3) as u32;
                push_tri(base, base + 1, base + 2);
            }
        }
    }

    if edge_indices.is_empty() {
        return None;
    }

    let normals = match src.try_attribute(Mesh::ATTRIBUTE_NORMAL) {
        Ok(VertexAttributeValues::Float32x3(n)) if n.len() == vert_count => n.clone(),
        _ => vec![[0.0, 1.0, 0.0]; vert_count],
    };

    Some(
        Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default())
            .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions.clone())
            .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
            .with_inserted_indices(Indices::U32(edge_indices)),
    )
}

#[derive(SystemParam)]
pub struct ViewportShadingAssets<'w> {
    meshes: ResMut<'w, Assets<Mesh>>,
    std_materials: ResMut<'w, Assets<StandardMaterial>>,
    pbr_ext_materials: Option<Res<'w, Assets<PbrExtendedMaterial>>>,
    water_materials: Option<Res<'w, Assets<WaterExtendedMaterial>>>,
    clip_materials: Option<Res<'w, Assets<ClippableStandardMaterial>>>,
}

type ShadingTargetQueryData = (
    Entity,
    &'static TwinSceneEntity,
    &'static Mesh3d,
    Option<&'static MeshMaterial3d<StandardMaterial>>,
    Option<&'static MeshMaterial3d<PbrExtendedMaterial>>,
    Option<&'static MeshMaterial3d<WaterExtendedMaterial>>,
    Option<&'static MeshMaterial3d<ClippableStandardMaterial>>,
    Option<&'static WaterSurfaceRuntime>,
    Option<&'static ShadingOverrideBackup>,
);

type ShadingTargetFilter = (
    Without<TwinGridEntity>,
    Without<ProceduralSkyDome>,
    Without<BirdAgentEntity>,
    Without<WeatherParticleEntity>,
    Without<MeshMaterial3d<LocalizedCloudMaterial>>,
    Without<PendingPbrExtUpgrade>,
);

fn resolve_cull_and_double_sided(
    orig: &ShadingOriginalMaterial,
    assets: &ViewportShadingAssets<'_>,
) -> (Option<Face>, bool) {
    match orig {
        ShadingOriginalMaterial::Standard(h) => assets
            .std_materials
            .get(h)
            .map_or((Some(Face::Back), false), |m| (m.cull_mode, m.double_sided)),
        ShadingOriginalMaterial::PbrExt(h) => assets
            .pbr_ext_materials
            .as_deref()
            .and_then(|a| a.get(h))
            .map_or((Some(Face::Back), false), |m| {
                (m.base.cull_mode, m.base.double_sided)
            }),
        ShadingOriginalMaterial::WaterExt(h) => assets
            .water_materials
            .as_deref()
            .and_then(|a| a.get(h))
            .map_or((Some(Face::Back), false), |m| {
                (m.base.cull_mode, m.base.double_sided)
            }),
        ShadingOriginalMaterial::Clippable(h) => assets
            .clip_materials
            .as_deref()
            .and_then(|a| a.get(h))
            .map_or((Some(Face::Back), false), |m| {
                (m.base.cull_mode, m.base.double_sided)
            }),
    }
}

fn restore_original_material(ecmd: &mut EntityCommands<'_>, orig: &ShadingOriginalMaterial) {
    match orig {
        ShadingOriginalMaterial::Standard(h) => {
            ecmd.insert(MeshMaterial3d(h.clone()));
        }
        ShadingOriginalMaterial::PbrExt(h) => {
            ecmd.remove::<MeshMaterial3d<StandardMaterial>>()
                .insert(MeshMaterial3d(h.clone()));
        }
        ShadingOriginalMaterial::WaterExt(h) => {
            ecmd.remove::<MeshMaterial3d<StandardMaterial>>()
                .insert(MeshMaterial3d(h.clone()));
        }
        ShadingOriginalMaterial::Clippable(h) => {
            ecmd.remove::<MeshMaterial3d<StandardMaterial>>()
                .insert(MeshMaterial3d(h.clone()));
        }
    }
}

/// Applies per-slot viewport shading (`Rendered`, `Solid`, `Wireframe`) in `PostUpdate`
/// after GLTF world bounds and material upgrades have flushed.
pub fn sync_viewport_shading(
    mut commands: Commands,
    mut shading: ResMut<SlotViewportShading>,
    mut assets: ViewportShadingAssets<'_>,
    targets: Query<ShadingTargetQueryData, ShadingTargetFilter>,
    backups: Query<(), With<ShadingOverrideBackup>>,
) {
    if shading.all_slots_rendered() && backups.is_empty() {
        return;
    }
    for (entity, twin_ent, mesh3d, std_mat, pbr_mat, water_mat, clip_mat, water_rt, backup) in
        &targets
    {
        if water_rt.is_some_and(|rt| !rt.upgraded) {
            continue;
        }
        let desired = shading.slot_mode(twin_ent.slot);
        let applied = backup.map_or(TwinViewportShading::Rendered, |b| b.applied_mode);
        let wireframe_stale = desired == TwinViewportShading::Wireframe
            && applied == TwinViewportShading::Wireframe
            && backup
                .and_then(|b| b.original_mesh.as_ref())
                .is_some_and(|orig| !shading.has_cached_wireframe(orig.id()));
        if desired == applied && !wireframe_stale {
            continue;
        }

        let (orig_mesh, orig_mat) = if let Some(prev) = backup {
            (
                prev.original_mesh
                    .clone()
                    .unwrap_or_else(|| mesh3d.0.clone()),
                prev.original_material.clone(),
            )
        } else {
            let Some(detected_mat) = pbr_mat
                .map(|m| ShadingOriginalMaterial::PbrExt(m.0.clone()))
                .or_else(|| water_mat.map(|m| ShadingOriginalMaterial::WaterExt(m.0.clone())))
                .or_else(|| clip_mat.map(|m| ShadingOriginalMaterial::Clippable(m.0.clone())))
                .or_else(|| std_mat.map(|m| ShadingOriginalMaterial::Standard(m.0.clone())))
            else {
                continue;
            };
            (mesh3d.0.clone(), detected_mat)
        };

        match desired {
            TwinViewportShading::Rendered => {
                if let Some(prev) = backup {
                    let mut ecmd = commands.entity(entity);
                    if let Some(restored_mesh) = &prev.original_mesh {
                        ecmd.insert(Mesh3d(restored_mesh.clone()));
                    }
                    restore_original_material(&mut ecmd, &prev.original_material);
                    ecmd.remove::<ShadingOverrideBackup>();
                }
            }
            TwinViewportShading::Solid => {
                let (cull_mode, double_sided) = resolve_cull_and_double_sided(&orig_mat, &assets);
                let solid_mat = shading.ensure_solid_material(
                    &mut assets.std_materials,
                    cull_mode,
                    double_sided,
                );
                let mut ecmd = commands.entity(entity);
                if backup.is_some_and(|b| b.original_mesh.is_some()) {
                    ecmd.insert(Mesh3d(orig_mesh));
                }
                if backup.is_none() {
                    match &orig_mat {
                        ShadingOriginalMaterial::Standard(_) => {}
                        ShadingOriginalMaterial::PbrExt(_) => {
                            ecmd.remove::<MeshMaterial3d<PbrExtendedMaterial>>();
                        }
                        ShadingOriginalMaterial::WaterExt(_) => {
                            ecmd.remove::<MeshMaterial3d<WaterExtendedMaterial>>();
                        }
                        ShadingOriginalMaterial::Clippable(_) => {
                            ecmd.remove::<MeshMaterial3d<ClippableStandardMaterial>>();
                        }
                    }
                }
                ecmd.insert((
                    MeshMaterial3d(solid_mat),
                    ShadingOverrideBackup {
                        applied_mode: TwinViewportShading::Solid,
                        original_mesh: None,
                        original_material: orig_mat,
                    },
                ));
            }
            TwinViewportShading::Wireframe => {
                let Some(edge_mesh) =
                    shading.get_or_build_wireframe_mesh(&orig_mesh, &mut assets.meshes)
                else {
                    // Skip non-TriangleList meshes (ParametricLine, VideoFusion frustum, etc.).
                    // If transitioning out of `Solid`, restore `Rendered` so it isn't stuck in clay.
                    if let Some(prev) = backup {
                        let mut ecmd = commands.entity(entity);
                        restore_original_material(&mut ecmd, &prev.original_material);
                        ecmd.remove::<ShadingOverrideBackup>();
                    }
                    continue;
                };
                let wire_mat = shading.ensure_wireframe_material(&mut assets.std_materials);
                let mut ecmd = commands.entity(entity);
                if backup.is_none() {
                    match &orig_mat {
                        ShadingOriginalMaterial::Standard(_) => {}
                        ShadingOriginalMaterial::PbrExt(_) => {
                            ecmd.remove::<MeshMaterial3d<PbrExtendedMaterial>>();
                        }
                        ShadingOriginalMaterial::WaterExt(_) => {
                            ecmd.remove::<MeshMaterial3d<WaterExtendedMaterial>>();
                        }
                        ShadingOriginalMaterial::Clippable(_) => {
                            ecmd.remove::<MeshMaterial3d<ClippableStandardMaterial>>();
                        }
                    }
                }
                ecmd.insert((
                    Mesh3d(edge_mesh),
                    MeshMaterial3d(wire_mat),
                    ShadingOverrideBackup {
                        applied_mode: TwinViewportShading::Wireframe,
                        original_mesh: Some(orig_mesh),
                        original_material: orig_mat,
                    },
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        env::{LocalizedCloudUniform, ProceduralSkyMaterial, ProceduralSkyUniform},
        materials::{
            PbrExtUniform,
            water::{WaterExtendedMaterial, WaterExtension, WaterSurfaceRuntime, WaterUpgradeSpec},
        },
        models::clipping::ClippingExtension,
    };

    fn test_app() -> App {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<Assets<PbrExtendedMaterial>>()
            .init_resource::<Assets<WaterExtendedMaterial>>()
            .init_resource::<Assets<ClippableStandardMaterial>>()
            .init_resource::<Assets<ProceduralSkyMaterial>>()
            .init_resource::<Assets<LocalizedCloudMaterial>>()
            .init_resource::<SlotViewportShading>()
            .add_systems(PostUpdate, sync_viewport_shading);
        app
    }

    #[test]
    fn wireframe_edges_mesh_deduplicates_triangle_edges_and_skips_line_list() {
        let tri_mesh = Mesh::from(Cuboid::from_size(Vec3::ONE));
        let wire = build_wireframe_edges_mesh(&tri_mesh).expect("cuboid produces LineList edges");
        assert_eq!(wire.primitive_topology(), PrimitiveTopology::LineList);
        assert!(wire.try_attribute(Mesh::ATTRIBUTE_POSITION).is_ok());
        assert!(wire.try_attribute(Mesh::ATTRIBUTE_NORMAL).is_ok());
        assert!(matches!(wire.try_indices(), Ok(Indices::U32(idx)) if !idx.is_empty()));

        let line_mesh = Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default())
            .with_inserted_attribute(
                Mesh::ATTRIBUTE_POSITION,
                vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]],
            );
        assert!(build_wireframe_edges_mesh(&line_mesh).is_none());
    }

    #[test]
    fn rendered_solid_wireframe_rendered_restores_all_material_types_without_mutating_sources() {
        let mut app = test_app();

        let tri_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::from_size(Vec3::ONE));
        let line_mesh = app.world_mut().resource_mut::<Assets<Mesh>>().add(
            Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default())
                .with_inserted_attribute(
                    Mesh::ATTRIBUTE_POSITION,
                    vec![[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]],
                ),
        );

        let std_color = Color::srgb(0.9, 0.2, 0.1);
        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color: std_color,
                cull_mode: Some(Face::Front),
                ..default()
            });
        let pbr_mat = app
            .world_mut()
            .resource_mut::<Assets<PbrExtendedMaterial>>()
            .add(PbrExtendedMaterial {
                base: StandardMaterial {
                    base_color: Color::srgb(0.1, 0.8, 0.2),
                    double_sided: true,
                    cull_mode: None,
                    ..default()
                },
                extension: crate::materials::PbrSurfaceExtension {
                    uniforms: PbrExtUniform::default(),
                    ..Default::default()
                },
            });
        let water_mat = app
            .world_mut()
            .resource_mut::<Assets<WaterExtendedMaterial>>()
            .add(WaterExtendedMaterial {
                base: StandardMaterial {
                    base_color: Color::srgb(0.1, 0.4, 0.9),
                    ..default()
                },
                extension: WaterExtension::default(),
            });
        let clip_mat = app
            .world_mut()
            .resource_mut::<Assets<ClippableStandardMaterial>>()
            .add(ClippableStandardMaterial {
                base: StandardMaterial {
                    base_color: Color::srgb(0.8, 0.7, 0.2),
                    ..default()
                },
                extension: ClippingExtension::default(),
            });

        let e_std = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "std".into(),
                    is_root: true,
                },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(std_mat.clone()),
            ))
            .id();
        let e_pbr = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "pbr".into(),
                    is_root: true,
                },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(pbr_mat.clone()),
            ))
            .id();
        let e_water = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "water".into(),
                    is_root: true,
                },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(water_mat.clone()),
                WaterSurfaceRuntime {
                    slot: 0,
                    spec: WaterUpgradeSpec::default(),
                    base_standard: StandardMaterial::default(),
                    mesh_handle: tri_mesh.clone(),
                    water_mat_handle: Some(water_mat.clone()),
                    geometry_signature: 0,
                    upgraded: true,
                },
            ))
            .id();
        let e_clip = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "clip".into(),
                    is_root: true,
                },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(clip_mat.clone()),
            ))
            .id();
        let e_line = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "line".into(),
                    is_root: true,
                },
                Mesh3d(line_mesh.clone()),
                MeshMaterial3d(std_mat.clone()),
            ))
            .id();

        // Excluded helper entities
        let e_grid = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "__grid__".into(),
                    is_root: true,
                },
                TwinGridEntity { slot: 0 },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(std_mat.clone()),
            ))
            .id();
        let sky_mat = app
            .world_mut()
            .resource_mut::<Assets<ProceduralSkyMaterial>>()
            .add(ProceduralSkyMaterial {
                uniforms: ProceduralSkyUniform::default(),
                transparent: false,
                stars_only: false,
            });
        let e_sky = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "__sky__".into(),
                    is_root: true,
                },
                ProceduralSkyDome { slot: 0 },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(sky_mat),
            ))
            .id();
        let e_bird = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "__bird__".into(),
                    is_root: true,
                },
                BirdAgentEntity { slot: 0, index: 0 },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(std_mat.clone()),
            ))
            .id();
        let e_weather = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "__weather__".into(),
                    is_root: true,
                },
                WeatherParticleEntity { slot: 0 },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(std_mat.clone()),
            ))
            .id();
        let cloud_mat = app
            .world_mut()
            .resource_mut::<Assets<LocalizedCloudMaterial>>()
            .add(LocalizedCloudMaterial {
                uniforms: LocalizedCloudUniform {
                    color: Vec4::ONE,
                    params: Vec4::ONE,
                },
            });
        let e_cloud = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "__cloud__".into(),
                    is_root: true,
                },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(cloud_mat),
            ))
            .id();

        // Slot 1 entity must stay untouched when slot 0 toggles.
        let e_slot1 = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 1,
                    layer_id: "other-slot".into(),
                    is_root: true,
                },
                Mesh3d(tri_mesh.clone()),
                MeshMaterial3d(std_mat.clone()),
            ))
            .id();

        // 1. Rendered -> Solid
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Solid);
        app.update();

        for ent in [e_std, e_pbr, e_water, e_clip] {
            let backup = app
                .world()
                .entity(ent)
                .get::<ShadingOverrideBackup>()
                .expect("Solid backup attached");
            assert_eq!(backup.applied_mode, TwinViewportShading::Solid);
            assert!(
                app.world()
                    .entity(ent)
                    .get::<MeshMaterial3d<StandardMaterial>>()
                    .is_some()
            );
        }
        // Cull mode / double-sided preserved on Solid materials
        let pbr_solid_h = &app
            .world()
            .entity(e_pbr)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("solid mat")
            .0;
        let pbr_solid_mat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(pbr_solid_h)
            .expect("solid mat asset");
        assert!(pbr_solid_mat.double_sided && pbr_solid_mat.cull_mode.is_none());

        let std_solid_h = &app
            .world()
            .entity(e_std)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("solid mat")
            .0;
        let std_solid_mat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(std_solid_h)
            .expect("solid mat asset");
        assert_eq!(std_solid_mat.cull_mode, Some(Face::Front));

        // Original StandardMaterial asset was NOT mutated!
        assert_eq!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(&std_mat)
                .expect("orig std mat")
                .base_color,
            std_color
        );

        // Helpers and slot 1 untouched
        for helper in [e_grid, e_sky, e_bird, e_weather, e_cloud, e_slot1] {
            assert!(
                app.world()
                    .entity(helper)
                    .get::<ShadingOverrideBackup>()
                    .is_none()
            );
        }

        // 2. Solid -> Wireframe
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Wireframe);
        app.update();

        for ent in [e_std, e_pbr, e_water, e_clip] {
            let backup = app
                .world()
                .entity(ent)
                .get::<ShadingOverrideBackup>()
                .expect("Wireframe backup attached");
            assert_eq!(backup.applied_mode, TwinViewportShading::Wireframe);
            assert_eq!(backup.original_mesh.as_ref(), Some(&tri_mesh));
            let m3d = app.world().entity(ent).get::<Mesh3d>().expect("Mesh3d");
            assert_ne!(m3d.0, tri_mesh);
            let wire_mesh = app
                .world()
                .resource::<Assets<Mesh>>()
                .get(&m3d.0)
                .expect("wire mesh");
            assert_eq!(wire_mesh.primitive_topology(), PrimitiveTopology::LineList);
        }
        // Non-TriangleList LineList entity skips wireframe mesh swap and restores from Solid cleanly.
        assert!(
            app.world()
                .entity(e_line)
                .get::<ShadingOverrideBackup>()
                .is_none()
        );
        assert_eq!(
            app.world().entity(e_line).get::<Mesh3d>().expect("line").0,
            line_mesh
        );

        // 3. Wireframe -> Rendered
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Rendered);
        app.update();

        for ent in [e_std, e_pbr, e_water, e_clip] {
            assert!(
                app.world()
                    .entity(ent)
                    .get::<ShadingOverrideBackup>()
                    .is_none()
            );
            assert_eq!(
                app.world().entity(ent).get::<Mesh3d>().expect("mesh").0,
                tri_mesh
            );
        }
        assert_eq!(
            app.world()
                .entity(e_std)
                .get::<MeshMaterial3d<StandardMaterial>>()
                .expect("std")
                .0,
            std_mat
        );
        assert_eq!(
            app.world()
                .entity(e_pbr)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("pbr")
                .0,
            pbr_mat
        );
        assert_eq!(
            app.world()
                .entity(e_water)
                .get::<MeshMaterial3d<WaterExtendedMaterial>>()
                .expect("water")
                .0,
            water_mat
        );
        assert_eq!(
            app.world()
                .entity(e_clip)
                .get::<MeshMaterial3d<ClippableStandardMaterial>>()
                .expect("clip")
                .0,
            clip_mat
        );

        // Clear slot resets mode without affecting other slots
        let mut shading = app.world_mut().resource_mut::<SlotViewportShading>();
        shading.set_slot_mode(0, TwinViewportShading::Solid);
        shading.set_slot_mode(1, TwinViewportShading::Wireframe);
        shading.clear_slot(0);
        assert_eq!(shading.slot_mode(0), TwinViewportShading::Rendered);
        assert_eq!(shading.slot_mode(1), TwinViewportShading::Wireframe);
    }

    #[test]
    fn shading_and_pbr_upgrade_complete_before_asset_events_without_dual_materials() {
        #[derive(Resource, Default)]
        struct PostAssetSnapshot {
            has_std: bool,
            has_pbr: bool,
        }

        let mut app = App::new();
        app.add_plugins((
            bevy::asset::AssetPlugin::default(),
            bevy::time::TimePlugin,
            bevy::transform::TransformPlugin,
            crate::TwinScene3dPlugin,
        ));
        app.init_resource::<PostAssetSnapshot>();
        app.init_asset::<Mesh>();
        app.init_asset::<Image>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<PbrExtendedMaterial>();
        app.init_asset::<WaterExtendedMaterial>();
        app.init_asset::<ClippableStandardMaterial>();

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(1.0, 1.0, 1.0));
        let std_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let target = app
            .world_mut()
            .spawn((
                Mesh3d(mesh_h),
                MeshMaterial3d(std_h),
                Transform::default(),
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "plane".to_owned(),
                    is_root: true,
                },
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "plane".to_owned(),
                    extension: crate::materials::PbrSurfaceExtension {
                        uniforms: PbrExtUniform::default(),
                        ..Default::default()
                    },
                    lightmap: None,
                },
            ))
            .id();

        type MaterialPairQuery<'w, 's> = Query<
            'w,
            's,
            (
                Option<&'static MeshMaterial3d<StandardMaterial>>,
                Option<&'static MeshMaterial3d<PbrExtendedMaterial>>,
            ),
        >;

        app.add_systems(
            PostUpdate,
            (move |mut snap: ResMut<PostAssetSnapshot>, q: MaterialPairQuery<'_, '_>| {
                if let Ok((std_m, pbr_m)) = q.get(target) {
                    snap.has_std = std_m.is_some();
                    snap.has_pbr = pbr_m.is_some();
                }
            })
            .after(bevy::asset::AssetEventSystems),
        );

        // Tick 1: PendingPbrExtUpgrade must promote to PbrExtendedMaterial BEFORE AssetEventSystems.
        app.update();
        let s1 = app.world().resource::<PostAssetSnapshot>();
        assert!(
            !s1.has_std && s1.has_pbr,
            "expected clean PbrExtendedMaterial after AssetEventSystems"
        );

        // Tick 2: Switch Rendered -> Wireframe -> must swap to StandardMaterial before AssetEventSystems.
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Wireframe);
        app.update();
        let s2 = app.world().resource::<PostAssetSnapshot>();
        assert!(
            s2.has_std && !s2.has_pbr,
            "expected clean StandardMaterial in Wireframe"
        );

        // Tick 3: Switch Wireframe -> Solid -> remains StandardMaterial only.
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Solid);
        app.update();
        let s3 = app.world().resource::<PostAssetSnapshot>();
        assert!(
            s3.has_std && !s3.has_pbr,
            "expected clean StandardMaterial in Solid"
        );

        // Tick 4: Switch Solid -> Rendered -> must restore PbrExtendedMaterial & remove StandardMaterial
        // BEFORE AssetEventSystems so Bevy's check_entities_needing_specialization sees the swap same-frame.
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Rendered);
        app.update();
        let s4 = app.world().resource::<PostAssetSnapshot>();
        assert!(
            !s4.has_std && s4.has_pbr,
            "expected clean PbrExtendedMaterial restored before AssetEventSystems"
        );
    }

    #[test]
    fn sync_viewport_shading_short_circuits_when_all_slots_rendered_and_no_backups() {
        let mut app = test_app();
        assert!(
            app.world()
                .resource::<SlotViewportShading>()
                .all_slots_rendered()
        );

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::from_size(Vec3::ONE));
        let mat_h = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let target = app
            .world_mut()
            .spawn((
                Mesh3d(mesh_h),
                MeshMaterial3d(mat_h.clone()),
                Transform::default(),
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "box".to_owned(),
                    is_root: true,
                },
            ))
            .id();

        app.update();
        let entity_ref = app.world().entity(target);
        assert!(entity_ref.get::<ShadingOverrideBackup>().is_none());
        assert_eq!(
            entity_ref
                .get::<MeshMaterial3d<StandardMaterial>>()
                .map(|m| m.0.id()),
            Some(mat_h.id())
        );

        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(3, TwinViewportShading::Solid);
        assert!(
            !app.world()
                .resource::<SlotViewportShading>()
                .all_slots_rendered()
        );
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Solid);
        app.update();
        assert!(
            app.world()
                .entity(target)
                .get::<ShadingOverrideBackup>()
                .is_some()
        );

        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .clear_slot(3);
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .clear_slot(0);
        assert!(
            app.world()
                .resource::<SlotViewportShading>()
                .all_slots_rendered()
        );
        app.update();
        let restored = app.world().entity(target);
        assert!(restored.get::<ShadingOverrideBackup>().is_none());
        assert_eq!(
            restored
                .get::<MeshMaterial3d<StandardMaterial>>()
                .map(|m| m.0.id()),
            Some(mat_h.id())
        );
    }
}
