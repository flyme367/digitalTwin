//! M3.2 10-Section PBR, AO Regions, Water Bodies, Shallow Water, Procedural Terrain,
//! Vegetation Brushes, and Material Brushes subsystem (`F11`).

pub mod ao_bake;
pub mod ao_region;
pub mod pbr_ext;
pub mod shallow_water;
pub mod terrain;
pub mod vegetation;
pub mod water;

use std::{
    hash::{Hash, Hasher},
    marker::PhantomData,
    sync::atomic::{AtomicU64, Ordering},
};

use bevy::{
    asset::{AssetId, load_internal_asset, uuid::Uuid},
    pbr::{MaterialPlugin, StandardMaterial},
    platform::collections::{HashMap, HashSet},
    prelude::*,
    transform::TransformSystems,
};
use digitaltwin_scene::{
    CameraPose, TwinMaterialDef, TwinMaterialKind, TwinNodeKind, TwinNodePayload, TwinSceneNode,
};

pub use ao_bake::{
    AoBakeCache, AoBakeEntry, AoRegionHelperMesh, AoRegionHelperVolume, bake_ao_regions,
    bake_heightfield_ao, bake_resolution,
};
pub use ao_region::{AoRegionRegistry, AoRegionVolume, MAX_AO_REGIONS};
pub use pbr_ext::{
    ALPHA_INDEX_SORT_STRIDE, AlphaIndexSortOrder, DecalProjectorVolume,
    PBR_EXT_PREPASS_SHADER_HANDLE, PBR_EXT_SHADER_HANDLE, PbrBuildOptions, PbrExtKey,
    PbrExtUniform, PbrExtendedMaterial, PbrSurfaceExtension, PendingPbrExtUpgrade,
    SharedPbrExtBatch, apply_alpha_index_depth_bias, apply_alpha_index_to_transparent_3d,
    build_lightmap_component, build_pbr_extended_material, build_standard_material_from_pbr,
    compute_alpha_index_sort_depth_bias, map_pbr_alpha_mode, map_pbr_alpha_mode_with_cutoff,
    map_uv_channel, mesh_has_uv1,
};
pub use terrain::{
    BuiltTerrainMesh, DEFAULT_FRAME_SLICE_VERTEX_BUDGET, DEFAULT_TERRAIN_PREVIEW_SUBDIVISIONS,
    TerrainAsyncBuildTask, TerrainAsyncConfig, TerrainAsyncMode, TerrainBuildStage,
    TerrainFrameSliceBudgetState, TerrainHeightmapSnapshot, TerrainMeshBuildSpec,
    TerrainMeshBuildStepper, TerrainSculptCommand, TerrainSculptKind,
    evaluate_alpine_relief_with_seed,
};

use bevy::ecs::system::SystemParam;

use crate::{
    asset_hub::BinaryAssetHub,
    env::{SlotSurfaceModifiers, WeatherRuntimeState},
    key_ref::SlotKeyRef,
    plotting::video_fusion::{
        MAX_SIMULTANEOUS_VF_PROJECTORS, VideoFusionProjector, VideoFusionRegistry,
    },
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, canon_f32_bits, look_at_stable,
    },
};

/// `PostUpdate` system set for material upgrades (Water / `PbrExtendedMaterial`) that must
/// complete before viewport shading overrides and Bevy's `AssetEventSystems`.
#[derive(SystemSet, Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct MaterialUpgradeSystems;

/// Installs the PBR/AO/Water/ShallowWater/Terrain/Vegetation/MaterialBrush subsystem plugin.
pub struct MaterialsPlugin;

impl Plugin for MaterialsPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<AoRegionRegistry>()
            .init_resource::<AoBakeCache>()
            .init_resource::<SharedPbrExtPool>()
            .init_resource::<terrain::TerrainAsyncConfig>()
            .init_resource::<terrain::TerrainFrameSliceBudgetState>()
            .init_resource::<water::WaterStandardMaterialRegistry>()
            .init_resource::<shallow_water::ShallowWaterSkipRegistry>();

        if app.world().contains_resource::<Assets<Shader>>() {
            load_internal_asset!(
                app,
                pbr_ext::PBR_EXT_SHADER_HANDLE,
                "pbr_ext.wgsl",
                Shader::from_wesl
            );
            load_internal_asset!(
                app,
                pbr_ext::PBR_EXT_PREPASS_SHADER_HANDLE,
                "pbr_ext_prepass.wesl",
                Shader::from_wesl
            );
            load_internal_asset!(
                app,
                water::WATER_SHADER_HANDLE,
                "water.wgsl",
                Shader::from_wesl
            );
        }

        if app.is_plugin_added::<bevy::asset::AssetPlugin>()
            && app.is_plugin_added::<bevy::pbr::PbrPlugin>()
        {
            app.add_plugins((
                MaterialPlugin::<pbr_ext::PbrExtendedMaterial>::default(),
                MaterialPlugin::<water::WaterExtendedMaterial>::default(),
            ));
        } else {
            app.init_resource::<Assets<pbr_ext::PbrExtendedMaterial>>();
            app.init_resource::<Assets<water::WaterExtendedMaterial>>();
        }

        app.add_systems(
            PostUpdate,
            (
                water::upgrade_pending_water_materials,
                ao_bake::bake_ao_regions.after(terrain::resolve_pending_terrain_heightmaps),
                sync_pbr_ext_runtime
                    .after(water::upgrade_pending_water_materials)
                    .after(ao_bake::bake_ao_regions),
                water::update_water_uniforms.after(water::upgrade_pending_water_materials),
                shallow_water::step_shallow_water_simulations
                    .after(terrain::resolve_pending_terrain_heightmaps),
                terrain::apply_pending_material_brush_updates
                    .before(water::upgrade_pending_water_materials)
                    .before(terrain::conform_material_brushes_to_terrain),
                terrain::resolve_pending_terrain_heightmaps,
                terrain::conform_material_brushes_to_terrain
                    .after(terrain::resolve_pending_terrain_heightmaps),
                vegetation::resolve_pending_vegetation_models,
                vegetation::update_vegetation_lod_and_wind,
            )
                .in_set(MaterialUpgradeSystems)
                .before(TransformSystems::Propagate)
                .before(bevy::asset::AssetEventSystems),
        );
    }
}

/// Inputs passed to [`resolve_node_material`].
pub struct MaterialResolveInput<'a> {
    /// Target scene node being materialized.
    pub node: &'a TwinSceneNode,
    /// Document material lookup table keyed by material ID.
    pub material_map: &'a HashMap<&'a str, &'a TwinMaterialDef>,
    /// True when `SceneRuntimeClock` is in night phase.
    pub is_night: bool,
    /// Active weather surface wetness/snow modifiers for the slot.
    pub weather_mods: SlotSurfaceModifiers,
    /// Whether this node is currently selected.
    pub selected: bool,
    /// Whether this node is currently hovered.
    pub hovered: bool,
    /// Shared binary asset hub for resolving textures (`mem://` / RGBA).
    pub binary_hub: Option<&'a BinaryAssetHub>,
}

/// Reads a boolean node property across multiple camelCase/kebab-case/snake_case/localized keys.
#[must_use]
pub fn node_prop_bool(node: &TwinSceneNode, keys: &[&str], default_val: bool) -> bool {
    crate::node_props::prop_bool(node, keys, default_val)
}

/// Returns whether daytime reflections are enabled for `node`.
#[must_use]
pub fn node_reflection_at_daytime(node: &TwinSceneNode) -> bool {
    node_prop_bool(
        node,
        &["reflectionAtDaytime", "reflection-at-daytime"],
        true,
    )
}

fn node_receive_ponding(node: &TwinSceneNode) -> bool {
    node_prop_bool(
        node,
        &[
            "receivePuddles",
            "receive-puddles",
            "receive_puddles",
            "receiveWater",
            "receive-water",
            "receive_water",
            "接收积水",
        ],
        true,
    )
}

fn node_receive_snow(node: &TwinSceneNode) -> bool {
    node_prop_bool(
        node,
        &["receiveSnow", "receive-snow", "receive_snow", "接收积雪"],
        true,
    )
}

fn node_receive_ao(node: &TwinSceneNode) -> bool {
    node_prop_bool(
        node,
        &[
            "receiveAoRegion",
            "receive-ao-area",
            "receive_ao_region",
            "receiveAoArea",
        ],
        true,
    )
}

fn build_resolved_standard_material(
    input: &MaterialResolveInput<'_>,
) -> (StandardMaterial, Option<water::WaterUpgradeSpec>) {
    let mat_def = input
        .node
        .material_id
        .as_deref()
        .and_then(|id| input.material_map.get(id).copied());

    if let Some(def) = mat_def
        && def.kind == TwinMaterialKind::Water
    {
        let ssr_thickness = match &input.node.payload {
            Some(TwinNodePayload::Primitive {
                reflection_thickness,
                ..
            }) => *reflection_thickness,
            Some(TwinNodePayload::Water { ssr_thickness, .. }) => *ssr_thickness,
            _ => 1.0,
        };
        let spec = water::WaterUpgradeSpec::from_material_def(
            Some(def),
            input.node,
            digitaltwin_scene::TwinWaterKind::Lake,
            digitaltwin_scene::TwinWaterWaveKind::Gerstner,
            ssr_thickness,
            input.is_night,
        );
        let mut std_mat = water::build_water_standard_material(&spec, input.binary_hub);
        if input.selected {
            std_mat.emissive = LinearRgba::rgb(0.32, 0.24, 0.03);
        } else if input.hovered {
            std_mat.emissive = LinearRgba::rgb(0.16, 0.12, 0.02);
        }
        return (std_mat, Some(spec));
    }

    if let Some(def) = mat_def
        && def.kind == TwinMaterialKind::AoRegion
    {
        return (
            StandardMaterial {
                base_color: Color::srgba(0.05, 0.05, 0.08, 0.08),
                alpha_mode: AlphaMode::Blend,
                unlit: true,
                double_sided: true,
                cull_mode: None,
                ..default()
            },
            None,
        );
    }

    let pbr_cfg = mat_def.and_then(|mat| mat.pbr.as_ref());
    let is_wireframe_only = mat_def.is_some_and(pbr_ext::material_requests_wireframe);
    let ao_volumes = if is_wireframe_only {
        AoRegionRegistry::collect_from_material_map(input.material_map)
    } else {
        Vec::new()
    };
    let receive_water = node_receive_ponding(input.node);
    let receive_snow = node_receive_snow(input.node);
    let receive_ao = node_receive_ao(input.node);

    let mut std_mat = build_standard_material_from_pbr(&PbrBuildOptions {
        node: input.node,
        pbr: pbr_cfg,
        ao_volumes: &ao_volumes,
        is_night: input.is_night,
        weather_mods: input.weather_mods,
        selected: input.selected,
        hovered: input.hovered,
        allow_daytime_reflection: node_reflection_at_daytime(input.node),
        node_receive_water: receive_water,
        node_receive_snow: receive_snow,
        node_receive_ao_region: receive_ao,
        binary_hub: input.binary_hub,
    });
    if let Some(def) = mat_def {
        pbr_ext::apply_material_extra_props(&mut std_mat, &def.extra_props, input.is_night);
    }
    (std_mat, None)
}

static NEXT_TRACKED_MAT_SEQ: AtomicU64 = AtomicU64::new(1);

fn insert_unique_standard_material(
    materials: &mut Assets<StandardMaterial>,
    mat: StandardMaterial,
) -> Handle<StandardMaterial> {
    let seq = NEXT_TRACKED_MAT_SEQ.fetch_add(1, Ordering::Relaxed);
    let uuid = Uuid::from_u64_pair(0x5457_494e_4d33_3200, seq);
    let _ = materials.insert(AssetId::Uuid { uuid }, mat);
    Handle::Uuid(uuid, PhantomData)
}

/// Resolves a Bevy [`StandardMaterial`] for `node` using full 10-section PBR, textures, AO regions,
/// water material fallback/promotion, weather modifiers, and selection state.
pub fn resolve_node_material(
    input: &MaterialResolveInput<'_>,
    materials: &mut Assets<StandardMaterial>,
) -> Handle<StandardMaterial> {
    let (mat, water_upgrade) = build_resolved_standard_material(input);
    let is_skip_shallow = matches!(
        &input.node.payload,
        Some(TwinNodePayload::Primitive {
            skip_shallow_water: true,
            ..
        })
    );
    let handle = if water_upgrade.is_some() || is_skip_shallow {
        insert_unique_standard_material(materials, mat)
    } else {
        materials.add(mat)
    };
    if is_skip_shallow {
        shallow_water::record_shallow_water_skip_handle(handle.id(), &input.node.id);
    }
    if let Some(spec) = water_upgrade {
        water::enqueue_water_standard_material(handle.id(), spec);
    }
    handle
}

/// Builds a [`PendingPbrExtUpgrade`] component for non-Water `Primitive`, `GltfModel`,
/// `InstancedMesh`, and fallback nodes so `sync_pbr_ext_runtime` promotes them to
/// [`PbrExtendedMaterial`] (`F13.1`, `F13.3`) while keeping `Water` promotion untouched.
#[must_use]
pub fn build_pending_pbr_ext_upgrade(
    slot: usize,
    input: &MaterialResolveInput<'_>,
    ao_volumes: &[AoRegionVolume],
) -> Option<PendingPbrExtUpgrade> {
    let mat_def = input
        .node
        .material_id
        .as_deref()
        .and_then(|id| input.material_map.get(id).copied());
    if mat_def.is_some_and(|m| {
        m.kind == TwinMaterialKind::Water || pbr_ext::material_requests_wireframe(m)
    }) {
        return None;
    }
    let pbr_cfg = mat_def.and_then(|m| m.pbr.as_ref());
    let receive_water = node_receive_ponding(input.node);
    let receive_snow = node_receive_snow(input.node);
    let receive_ao = node_receive_ao(input.node);

    let mut ext_mat = build_pbr_extended_material(&PbrBuildOptions {
        node: input.node,
        pbr: pbr_cfg,
        ao_volumes,
        is_night: input.is_night,
        weather_mods: input.weather_mods,
        selected: input.selected,
        hovered: input.hovered,
        allow_daytime_reflection: node_reflection_at_daytime(input.node),
        node_receive_water: receive_water,
        node_receive_snow: receive_snow,
        node_receive_ao_region: receive_ao,
        binary_hub: input.binary_hub,
    });
    if let Some(def) = mat_def {
        pbr_ext::apply_material_extra_props(&mut ext_mat.base, &def.extra_props, input.is_night);
        pbr_ext::apply_material_ext_uniform_props(&mut ext_mat.extension, &def.extra_props);
    }
    let lightmap = pbr_ext::build_lightmap_component_with_props(
        pbr_cfg,
        mat_def.map(|d| &d.extra_props),
        input.is_night,
        input.binary_hub,
    );
    Some(PendingPbrExtUpgrade {
        slot,
        node_id: input.node.id.clone(),
        extension: ext_mat.extension,
        lightmap,
    })
}

struct SharedPbrExtPoolEntry {
    handle: Handle<PbrExtendedMaterial>,
}

/// Per-slot canonical [`PbrExtendedMaterial`] pool for Bevy auto-instancing and COW isolation.
#[derive(Resource, Default)]
pub struct SharedPbrExtPool {
    entries: HashMap<(usize, u64), SharedPbrExtPoolEntry>,
}

#[inline]
fn hash_opt_image(tex: Option<&Handle<Image>>, h: &mut impl Hasher) {
    match tex {
        Some(handle) => {
            1u8.hash(h);
            handle.id().hash(h);
        }
        None => 0u8.hash(h),
    }
}

#[inline]
fn hash_linear_color(c: Color, h: &mut impl Hasher) {
    let lin = c.to_linear();
    canon_f32_bits(lin.red).hash(h);
    canon_f32_bits(lin.green).hash(h);
    canon_f32_bits(lin.blue).hash(h);
    canon_f32_bits(lin.alpha).hash(h);
}

#[inline]
fn hash_vec4_all(v: Vec4, h: &mut impl Hasher) {
    canon_f32_bits(v.x).hash(h);
    canon_f32_bits(v.y).hash(h);
    canon_f32_bits(v.z).hash(h);
    canon_f32_bits(v.w).hash(h);
}

fn hash_standard_material(base: &StandardMaterial, h: &mut impl Hasher) {
    hash_linear_color(base.base_color, h);
    std::mem::discriminant(&base.base_color_channel).hash(h);
    hash_opt_image(base.base_color_texture.as_ref(), h);
    canon_f32_bits(base.emissive.red).hash(h);
    canon_f32_bits(base.emissive.green).hash(h);
    canon_f32_bits(base.emissive.blue).hash(h);
    canon_f32_bits(base.emissive.alpha).hash(h);
    canon_f32_bits(base.emissive_exposure_weight).hash(h);
    std::mem::discriminant(&base.emissive_channel).hash(h);
    hash_opt_image(base.emissive_texture.as_ref(), h);
    canon_f32_bits(base.perceptual_roughness).hash(h);
    canon_f32_bits(base.metallic).hash(h);
    std::mem::discriminant(&base.metallic_roughness_channel).hash(h);
    hash_opt_image(base.metallic_roughness_texture.as_ref(), h);
    canon_f32_bits(base.reflectance).hash(h);
    hash_linear_color(base.specular_tint, h);
    canon_f32_bits(base.diffuse_transmission).hash(h);
    canon_f32_bits(base.specular_transmission).hash(h);
    canon_f32_bits(base.thickness).hash(h);
    canon_f32_bits(base.ior).hash(h);
    canon_f32_bits(base.attenuation_distance).hash(h);
    hash_linear_color(base.attenuation_color, h);
    std::mem::discriminant(&base.normal_map_channel).hash(h);
    hash_opt_image(base.normal_map_texture.as_ref(), h);
    base.flip_normal_map_y.hash(h);
    std::mem::discriminant(&base.occlusion_channel).hash(h);
    hash_opt_image(base.occlusion_texture.as_ref(), h);
    canon_f32_bits(base.clearcoat).hash(h);
    canon_f32_bits(base.clearcoat_perceptual_roughness).hash(h);
    canon_f32_bits(base.anisotropy_strength).hash(h);
    canon_f32_bits(base.anisotropy_rotation).hash(h);
    base.double_sided.hash(h);
    base.cull_mode.map(|f| std::mem::discriminant(&f)).hash(h);
    base.unlit.hash(h);
    base.fog_enabled.hash(h);
    std::mem::discriminant(&base.alpha_mode).hash(h);
    if let AlphaMode::Mask(cutoff) = base.alpha_mode {
        canon_f32_bits(cutoff).hash(h);
    }
    canon_f32_bits(base.depth_bias).hash(h);
    hash_opt_image(base.depth_map.as_ref(), h);
    canon_f32_bits(base.parallax_depth_scale).hash(h);
    match base.parallax_mapping_method {
        bevy::pbr::ParallaxMappingMethod::Occlusion => 0u8.hash(h),
        bevy::pbr::ParallaxMappingMethod::Relief { max_steps } => {
            1u8.hash(h);
            max_steps.hash(h);
        }
    }
    canon_f32_bits(base.max_parallax_layer_count).hash(h);
    canon_f32_bits(base.lightmap_exposure).hash(h);
    std::mem::discriminant(&base.opaque_render_method).hash(h);
    base.deferred_lighting_pass_id.hash(h);
    canon_f32_bits(base.uv_transform.matrix2.x_axis.x).hash(h);
    canon_f32_bits(base.uv_transform.matrix2.x_axis.y).hash(h);
    canon_f32_bits(base.uv_transform.matrix2.y_axis.x).hash(h);
    canon_f32_bits(base.uv_transform.matrix2.y_axis.y).hash(h);
    canon_f32_bits(base.uv_transform.translation.x).hash(h);
    canon_f32_bits(base.uv_transform.translation.y).hash(h);
}

fn compute_pbr_ext_batch_key(base: &StandardMaterial, ext: &PbrSurfaceExtension) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    hash_standard_material(base, &mut h);
    hash_opt_image(ext.alpha_texture.as_ref(), &mut h);
    hash_opt_image(ext.lightmap_texture.as_ref(), &mut h);
    ext.depth_write_override.hash(&mut h);
    ext.fractional_depth_bias.hash(&mut h);
    let u = &ext.uniforms;
    hash_vec4_all(u.params0, &mut h);
    hash_vec4_all(u.params1, &mut h);
    hash_vec4_all(u.weather_params, &mut h);
    hash_vec4_all(u.sss_and_flags, &mut h);
    canon_f32_bits(u.ao_meta.y).hash(&mut h);
    canon_f32_bits(u.ao_meta.z).hash(&mut h);
    canon_f32_bits(u.ao_meta.w).hash(&mut h);
    canon_f32_bits(u.tech_sweep_params.x).hash(&mut h);
    canon_f32_bits(u.tech_sweep_params.y).hash(&mut h);
    canon_f32_bits(u.tech_sweep_params.z).hash(&mut h);
    hash_vec4_all(u.tech_sweep_color, &mut h);
    hash_vec4_all(u.uv_scroll_params, &mut h);
    canon_f32_bits(u.extra_uv_and_spin.x).hash(&mut h);
    canon_f32_bits(u.extra_uv_and_spin.y).hash(&mut h);
    canon_f32_bits(u.extra_uv_and_spin.z).hash(&mut h);
    canon_f32_bits(u.decal_meta.x).hash(&mut h);
    canon_f32_bits(u.decal_meta.w).hash(&mut h);
    hash_vec4_all(u.holo_grid_params, &mut h);
    hash_vec4_all(u.holo_fresnel_color, &mut h);
    hash_vec4_all(u.holo_liquid_params, &mut h);
    canon_f32_bits(u.holo_liquid_color.x).hash(&mut h);
    canon_f32_bits(u.holo_liquid_color.y).hash(&mut h);
    canon_f32_bits(u.holo_liquid_color.z).hash(&mut h);
    canon_f32_bits(u.sss_sun_dir.w).hash(&mut h);
    h.finish()
}

#[derive(Clone, Debug)]
struct SlotEnvUniformData {
    ao_count: f32,
    ao_centers_radius: [Vec4; MAX_AO_REGIONS],
    ao_extents_intensity: [Vec4; MAX_AO_REGIONS],
    bake_active: f32,
    bake_y_range: Vec2,
    bake_bounds: Vec4,
    bake_texture: Option<Handle<Image>>,
    weather_mods: Option<(f32, f32)>,
    sun_dir: Option<Vec3>,
    motion_blur_per_object: bool,
}

fn resolve_slot_env(
    slot: usize,
    ao_registry: &AoRegionRegistry,
    ao_bake_cache: Option<&AoBakeCache>,
    weather_state: Option<&WeatherRuntimeState>,
    sun_state: Option<&crate::env::SunShadowRuntimeState>,
    prepass_state: Option<&crate::postfx::PrepassRuntimeState>,
) -> SlotEnvUniformData {
    let ao_vols = ao_registry.get_slot(slot);
    let (ao_centers_radius, ao_extents_intensity, ao_count_u) =
        AoRegionRegistry::pack_gpu_arrays(ao_vols);
    let (bake_active, bake_y_range, bake_bounds, bake_texture) =
        if let Some(atlas) = ao_bake_cache.and_then(|c| c.slot_atlas(slot)) {
            (
                2.0,
                Vec2::new(atlas.tile_res as f32, atlas.volume_count as f32),
                Vec4::new(4.0, 2.0, 0.25, 0.5),
                Some(atlas.image.clone()),
            )
        } else {
            ao_bake_cache.and_then(|c| c.first_for_slot(slot)).map_or(
                (0.0, Vec2::ZERO, Vec4::ZERO, None),
                |baked| {
                    (
                        1.0,
                        baked.y_range,
                        Vec4::new(
                            baked.min_xz.x,
                            baked.min_xz.y,
                            baked.size_xz.x,
                            baked.size_xz.y,
                        ),
                        Some(baked.image.clone()),
                    )
                },
            )
        };
    let weather_mods = weather_state.map(|ws| {
        let mods = ws.slot_surface_modifiers(slot);
        (
            mods.wetness.clamp(0.0, 1.0),
            mods.snow_cover.clamp(0.0, 1.0),
        )
    });
    let sun_dir = sun_state.and_then(|ss| ss.slot_sun_dir(slot));
    let motion_blur_per_object = prepass_state
        .and_then(|ps| ps.slots.get(&slot))
        .is_none_or(|s| s.motion_blur_per_object);
    SlotEnvUniformData {
        ao_count: ao_count_u as f32,
        ao_centers_radius,
        ao_extents_intensity,
        bake_active,
        bake_y_range,
        bake_bounds,
        bake_texture,
        weather_mods,
        sun_dir,
        motion_blur_per_object,
    }
}

fn apply_slot_env_to_uniforms(
    uniforms: &mut PbrExtUniform,
    env: &SlotEnvUniformData,
) -> Option<Handle<Image>> {
    uniforms.ao_meta.x = env.ao_count;
    uniforms.ao_centers_radius = env.ao_centers_radius;
    uniforms.ao_extents_intensity = env.ao_extents_intensity;
    let sel_rim = uniforms.ao_bake_params.x;
    uniforms.ao_bake_params = Vec4::new(
        sel_rim,
        env.bake_active,
        env.bake_y_range.x,
        env.bake_y_range.y,
    );
    uniforms.ao_bake_bounds = env.bake_bounds;
    if let Some((wet, snow)) = env.weather_mods {
        uniforms.weather_params.x = wet;
        uniforms.weather_params.y = snow;
    }
    if let Some(dir) = env.sun_dir {
        uniforms.sss_sun_dir.x = dir.x;
        uniforms.sss_sun_dir.y = dir.y;
        uniforms.sss_sun_dir.z = dir.z;
    }
    uniforms.motion_and_extra.x = if env.motion_blur_per_object { 1.0 } else { 0.0 };
    env.bake_texture.clone()
}

#[derive(Clone, Debug)]
struct MultiVfHit {
    count: usize,
    view_projs: [Mat4; MAX_SIMULTANEOUS_VF_PROJECTORS],
    alphas: [f32; MAX_SIMULTANEOUS_VF_PROJECTORS],
    biases: [f32; MAX_SIMULTANEOUS_VF_PROJECTORS],
    uv_rects: [Vec4; MAX_SIMULTANEOUS_VF_PROJECTORS],
    texture: Option<Handle<Image>>,
    revision: u64,
}

fn compute_vf_projector_matrix(proj: &VideoFusionProjector, receiver_pos: [f32; 3]) -> Mat4 {
    let pose = proj.camera_pose.unwrap_or_else(|| {
        let pos = proj.world_position;
        let target =
            if Vec3::from_array(pos).distance_squared(Vec3::from_array(receiver_pos)) > 1e-6 {
                receiver_pos
            } else {
                [pos[0], pos[1], pos[2] - 1.0]
            };
        CameraPose {
            position: pos,
            target,
        }
    });
    let fov_rad = proj.fov.clamp(5.0, 165.0).to_radians();
    let aspect = (proj.size[0].max(0.1) / proj.size[1].max(0.1)).clamp(0.1, 10.0);
    let near = proj.near.clamp(0.01, 100.0);
    let far = proj.far.max(near + 1.0);
    let proj_mat = bevy::camera::CameraProjection::get_clip_from_view(&PerspectiveProjection {
        fov: fov_rad,
        aspect_ratio: aspect,
        near,
        far,
        ..default()
    });
    let view_mat = look_at_stable(
        Vec3::from_array(pose.position),
        Vec3::from_array(pose.target),
    )
    .to_matrix()
    .inverse();
    proj_mat * view_mat
}

fn resolve_vf_projections(
    vf_reg: &mut VideoFusionRegistry,
    binary_hub: Option<&BinaryAssetHub>,
    images: Option<&mut Assets<Image>>,
    slot: usize,
    node_id: &str,
    receiver_pos: [f32; 3],
) -> Option<MultiVfHit> {
    // Keep the lexicographically smallest `MAX_SIMULTANEOUS_VF_PROJECTORS` matching projector IDs
    // on the stack so single- and zero-projector receivers allocate nothing on the heap.
    let mut matching_ids: [&str; MAX_SIMULTANEOUS_VF_PROJECTORS] =
        [""; MAX_SIMULTANEOUS_VF_PROJECTORS];
    let mut count = 0_usize;
    for ((s, pid), p) in &vf_reg.projectors {
        if *s != slot || !p.active_receiver_ids.iter().any(|id| id == node_id) {
            continue;
        }
        let pid = pid.as_str();
        let pos = matching_ids[..count].partition_point(|&existing| existing < pid);
        if pos < MAX_SIMULTANEOUS_VF_PROJECTORS {
            let end = count.min(MAX_SIMULTANEOUS_VF_PROJECTORS - 1);
            if end > pos {
                matching_ids.copy_within(pos..end, pos + 1);
            }
            matching_ids[pos] = pid;
            if count < MAX_SIMULTANEOUS_VF_PROJECTORS {
                count += 1;
            }
        }
    }
    if count == 0 {
        return None;
    }

    let mut view_projs = [Mat4::IDENTITY; MAX_SIMULTANEOUS_VF_PROJECTORS];
    let mut alphas = [0.0_f32; MAX_SIMULTANEOUS_VF_PROJECTORS];
    let mut biases = [0.0_f32; MAX_SIMULTANEOUS_VF_PROJECTORS];
    let mut tex_inputs: [Option<(Handle<Image>, u64)>; MAX_SIMULTANEOUS_VF_PROJECTORS] =
        [const { None }; MAX_SIMULTANEOUS_VF_PROJECTORS];

    for (i, &pid) in matching_ids[..count].iter().enumerate() {
        if let Some(proj) = vf_reg.projectors.get(&SlotKeyRef(slot, pid)) {
            view_projs[i] = compute_vf_projector_matrix(proj, receiver_pos);
            alphas[i] = proj.alpha.clamp(0.0, 1.0);
            biases[i] = proj.depth_bias;
        }
        let (tex_opt, rev) = vf_reg.resolve_projector_texture(slot, pid, binary_hub);
        tex_inputs[i] = tex_opt.map(|h| (h, rev));
    }

    if count == 1 {
        let (texture, revision) = match tex_inputs[0].take() {
            Some((h, r)) => (Some(h), r),
            None => (None, 0),
        };
        // Emit zero-area UV rects when the video texture is not yet decoded so `pbr_ext.wgsl`
        // skips sampling Bevy's opaque white 1×1 fallback texture while still exposing the matrix.
        let uv_rects = if texture.is_some() {
            [Vec4::new(0.0, 0.0, 1.0, 1.0); MAX_SIMULTANEOUS_VF_PROJECTORS]
        } else {
            [Vec4::ZERO; MAX_SIMULTANEOUS_VF_PROJECTORS]
        };
        return Some(MultiVfHit {
            count: 1,
            view_projs,
            alphas,
            biases,
            uv_rects,
            texture,
            revision,
        });
    }

    let cache_key = matching_ids[..count].join("|");
    if let Some(imgs) = images
        && let Some((atlas_h, uv_rects, rev)) =
            vf_reg.pack_multi_projector_atlas(slot, &cache_key, &tex_inputs[..count], imgs)
    {
        return Some(MultiVfHit {
            count,
            view_projs,
            alphas,
            biases,
            uv_rects,
            texture: Some(atlas_h),
            revision: rev,
        });
    }

    // Fallback when CPU `Assets<Image>` is unavailable (e.g., headless unit test without image data)
    // or no projector textures have loaded yet: expose all projector matrices/metas while only
    // enabling the UV rect for the slot whose texture is actually bound (preventing white-box
    // fallback artifacts or cross-slot texture leakage).
    let mut uv_rects = [Vec4::ZERO; MAX_SIMULTANEOUS_VF_PROJECTORS];
    let first_tex = tex_inputs
        .into_iter()
        .take(count)
        .enumerate()
        .find_map(|(idx, item)| item.map(|tex| (idx, tex)));
    let (texture, revision) = if let Some((idx, (h, r))) = first_tex {
        uv_rects[idx] = Vec4::new(0.0, 0.0, 1.0, 1.0);
        (Some(h), r)
    } else {
        (None, 0)
    };
    Some(MultiVfHit {
        count,
        view_projs,
        alphas,
        biases,
        uv_rects,
        texture,
        revision,
    })
}

type PbrExtEntityQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static TwinSceneEntity,
        &'static MeshMaterial3d<PbrExtendedMaterial>,
        Option<&'static GlobalTransform>,
        Option<&'static Transform>,
        Option<&'static SharedPbrExtBatch>,
    ),
>;

type PendingPbrExtQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static PendingPbrExtUpgrade,
        Option<&'static Mesh3d>,
        &'static MeshMaterial3d<StandardMaterial>,
        Option<&'static GlobalTransform>,
        Option<&'static Transform>,
        Option<&'static crate::models::Map3dRegionVisualPart>,
    ),
>;

#[derive(SystemParam)]
struct PbrExtRuntimeParams<'w, 's> {
    commands: Commands<'w, 's>,
    time: Option<Res<'w, Time>>,
    meshes: ResMut<'w, Assets<Mesh>>,
    std_materials: ResMut<'w, Assets<StandardMaterial>>,
    ext_materials: ResMut<'w, Assets<PbrExtendedMaterial>>,
    pool: ResMut<'w, SharedPbrExtPool>,
    water_registry: Res<'w, water::WaterStandardMaterialRegistry>,
    ao_registry: Res<'w, AoRegionRegistry>,
    ao_bake_cache: Option<Res<'w, AoBakeCache>>,
    weather_state: Option<Res<'w, WeatherRuntimeState>>,
    sun_state: Option<Res<'w, crate::env::SunShadowRuntimeState>>,
    prepass_state: Option<Res<'w, crate::postfx::PrepassRuntimeState>>,
    vf_registry: Option<ResMut<'w, VideoFusionRegistry>>,
    images: Option<ResMut<'w, Assets<Image>>>,
    binary_hub: Option<Res<'w, BinaryAssetHub>>,
    visual_registry: Option<Res<'w, crate::registry::NodeVisualRegistry>>,
    batch_q: Query<'w, 's, &'static SharedPbrExtBatch>,
    pending_q: PendingPbrExtQuery<'w, 's>,
    std_q: Query<'w, 's, &'static MeshMaterial3d<StandardMaterial>, Without<PendingPbrExtUpgrade>>,
    ext_q: PbrExtEntityQuery<'w, 's>,
    decal_q: Query<
        'w,
        's,
        (
            &'static TwinSceneEntity,
            &'static DecalProjectorVolume,
            Option<&'static GlobalTransform>,
            Option<&'static Visibility>,
        ),
    >,
}

struct ActiveDecalVolume<'a> {
    slot: usize,
    vol: &'a DecalProjectorVolume,
    center: Vec3,
    box_from_world: Mat4,
}

fn select_decal_for_receiver<'a>(
    decals: &'a [ActiveDecalVolume<'a>],
    slot: usize,
    layer_id: &str,
    receiver_pos: Option<Vec3>,
) -> Option<&'a ActiveDecalVolume<'a>> {
    if let Some(exact) = decals.iter().find(|d| {
        d.slot == slot
            && d.vol
                .target_mesh_id
                .as_deref()
                .is_some_and(|tid| tid == layer_id)
    }) {
        return Some(exact);
    }
    let untargeted = decals
        .iter()
        .filter(|d| d.slot == slot && d.vol.target_mesh_id.is_none());
    match receiver_pos {
        Some(pos) => untargeted.min_by(|a, b| {
            let da = a.center.distance_squared(pos);
            let db = b.center.distance_squared(pos);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        }),
        None => untargeted.min_by(|a, b| a.vol.node_id.cmp(&b.vol.node_id)),
    }
}

fn compute_material_dynamic_rgba_signature(
    hub: &BinaryAssetHub,
    base: &StandardMaterial,
    alpha_texture: Option<&Handle<Image>>,
    vf_texture: Option<&Handle<Image>>,
) -> u64 {
    let mut sig = 0_u64;
    for (slot_idx, tex) in [
        base.base_color_texture.as_ref(),
        base.emissive_texture.as_ref(),
        base.normal_map_texture.as_ref(),
        base.metallic_roughness_texture.as_ref(),
        base.occlusion_texture.as_ref(),
        alpha_texture,
        vf_texture,
    ]
    .into_iter()
    .enumerate()
    {
        if let Some(handle) = tex
            && let Some(rev) = hub.rgba_revision_for_id(handle.id())
        {
            let tag = ((slot_idx as u64) + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15);
            sig = sig.wrapping_add(rev.wrapping_mul(tag).max(1));
        }
    }
    sig
}

type VfHit = MultiVfHit;
type DecalHit = (f32, Mat4, Handle<Image>);

fn resolve_entity_vf_hit(
    vf_receivers: &HashSet<(usize, String)>,
    vf_registry: Option<&mut VideoFusionRegistry>,
    binary_hub: Option<&BinaryAssetHub>,
    images: Option<&mut Assets<Image>>,
    allow_vf_flag: f32,
    target: (usize, &str),
    receiver_pos: Option<Vec3>,
) -> Option<VfHit> {
    if vf_receivers.is_empty()
        || allow_vf_flag <= 0.5
        || !vf_receivers.contains(&SlotKeyRef(target.0, target.1))
    {
        return None;
    }
    let vf_reg = vf_registry?;
    resolve_vf_projections(
        vf_reg,
        binary_hub,
        images,
        target.0,
        target.1,
        receiver_pos.map_or([0.0, 0.0, 0.0], |v| v.to_array()),
    )
}

fn resolve_entity_decal_hit(
    active_decals: &[ActiveDecalVolume<'_>],
    binary_hub: Option<&BinaryAssetHub>,
    allow_decal_flag: f32,
    target: (usize, &str),
    receiver_pos: Option<Vec3>,
) -> Option<DecalHit> {
    if active_decals.is_empty() || allow_decal_flag <= 0.5 {
        return None;
    }
    let decal = select_decal_for_receiver(active_decals, target.0, target.1, receiver_pos)?;
    let tex_h = binary_hub.and_then(|hub| hub.resolve_image(&decal.vol.texture_url, false))?;
    Some((decal.vol.opacity, decal.box_from_world, tex_h))
}

fn apply_vf_hit_to_uniforms(
    uniforms: &mut PbrExtUniform,
    vf_hit: Option<VfHit>,
) -> (Option<Handle<Image>>, u64) {
    if let Some(hit) = vf_hit {
        uniforms.vf_view_proj = hit.view_projs[0];
        uniforms.clip_and_vf_meta.y = 1.0;
        uniforms.clip_and_vf_meta.z = hit.alphas[0];
        uniforms.clip_and_vf_meta.w = hit.biases[0];
        uniforms.vf_uv_rects = hit.uv_rects;
        for i in 0..3 {
            let slot_idx = i + 1;
            if slot_idx < hit.count {
                uniforms.vf_extra_view_projs[i] = hit.view_projs[slot_idx];
                uniforms.vf_extra_metas[i] =
                    Vec4::new(1.0, hit.alphas[slot_idx], hit.biases[slot_idx], 0.0);
            } else {
                uniforms.vf_extra_view_projs[i] = Mat4::IDENTITY;
                uniforms.vf_extra_metas[i] = Vec4::ZERO;
            }
        }
        (hit.texture, hit.revision)
    } else {
        uniforms.clip_and_vf_meta.y = 0.0;
        uniforms.vf_extra_view_projs = [Mat4::IDENTITY; 3];
        uniforms.vf_extra_metas = [Vec4::ZERO; 3];
        uniforms.vf_uv_rects = [Vec4::new(0.0, 0.0, 1.0, 1.0); 4];
        (None, 0)
    }
}

fn apply_decal_hit_to_uniforms(
    uniforms: &mut PbrExtUniform,
    decal_hit: Option<DecalHit>,
) -> Option<Handle<Image>> {
    if let Some((opacity, box_from_world, tex_h)) = decal_hit {
        uniforms.decal_meta.y = opacity;
        uniforms.decal_meta.z = 1.0;
        uniforms.decal_world_to_local = box_from_world;
        Some(tex_h)
    } else {
        uniforms.decal_meta.z = 0.0;
        None
    }
}

#[inline]
fn sync_time_uniforms(uniforms: &mut PbrExtUniform, elapsed_sec: f32) {
    if uniforms.tech_sweep_params.x > 0.5 {
        uniforms.tech_sweep_params.w = elapsed_sec;
    }
    if uniforms.extra_uv_and_spin.z.abs() > 1e-5 {
        uniforms.extra_uv_and_spin.w = elapsed_sec;
    }
    if uniforms.holo_liquid_params.x > 0.5 {
        uniforms.holo_liquid_color.w = elapsed_sec;
    }
}

fn insert_ext_material_with_rgba_sig(
    ext_materials: &mut Assets<PbrExtendedMaterial>,
    binary_hub: Option<&BinaryAssetHub>,
    synced_sigs: &mut HashMap<AssetId<PbrExtendedMaterial>, u64>,
    mat: PbrExtendedMaterial,
) -> Handle<PbrExtendedMaterial> {
    let rgba_sig = binary_hub.map_or(0, |hub| {
        compute_material_dynamic_rgba_signature(
            hub,
            &mat.base,
            mat.extension.alpha_texture.as_ref(),
            mat.extension.vf_texture.as_ref(),
        )
    });
    let handle = ext_materials.add(mat);
    if rgba_sig > 0 {
        synced_sigs.insert(handle.id(), rgba_sig);
    }
    handle
}

/// Promotes queued non-Water entities to [`PbrExtendedMaterial`] (with `UV_1`-guarded `Lightmap`)
/// and syncs per-frame `AoRegionRegistry`, weather wetness/snow, and `VideoFusionRegistry` projection.
fn sync_pbr_ext_runtime(
    mut params: PbrExtRuntimeParams<'_, '_>,
    mut removed_batches: RemovedComponents<SharedPbrExtBatch>,
    mut synced_ext_rgba_sigs: Local<HashMap<AssetId<PbrExtendedMaterial>, u64>>,
    mut synced_std_rgba_sigs: Local<HashMap<AssetId<StandardMaterial>, u64>>,
) {
    let active_decals: Vec<ActiveDecalVolume<'_>> = params
        .decal_q
        .iter()
        .filter(|(_, vol, _, vis)| {
            vis.is_none_or(|v| *v != Visibility::Hidden) && !vol.texture_url.trim().is_empty()
        })
        .map(|(ent, vol, gt, _)| {
            let (center, box_from_world) = match gt {
                Some(gt) if gt.affine().matrix3 != bevy::math::Mat3A::ZERO => {
                    let world_m =
                        gt.to_matrix() * Mat4::from_scale(vol.box_size.max(Vec3::splat(0.01)));
                    let inv = world_m.inverse();
                    if inv.is_finite() {
                        (gt.translation(), inv)
                    } else {
                        (vol.fallback_center, vol.fallback_box_from_world)
                    }
                }
                _ => (vol.fallback_center, vol.fallback_box_from_world),
            };
            ActiveDecalVolume {
                slot: ent.slot,
                vol,
                center,
                box_from_world,
            }
        })
        .collect();

    let vf_receivers: HashSet<(usize, String)> = params
        .vf_registry
        .as_deref()
        .map(|reg| {
            reg.projectors
                .iter()
                .flat_map(|((slot, _), proj)| {
                    proj.active_receiver_ids
                        .iter()
                        .map(move |id| (*slot, id.clone()))
                })
                .collect()
        })
        .unwrap_or_default();

    let elapsed_sec = params.time.as_deref().map_or(0.0, Time::elapsed_secs);
    let dt_sec = params.time.as_deref().map_or(0.0, Time::delta_secs);
    let has_dynamic_rgba = params
        .binary_hub
        .as_deref()
        .is_some_and(BinaryAssetHub::has_dynamic_rgba_textures);
    let mut slot_env_cache: HashMap<usize, SlotEnvUniformData> = HashMap::new();

    // Phase 1: Maintain & prune existing canonical pool handles (prune only when a batch removed).
    let has_removed_batches = !removed_batches.is_empty();
    if has_removed_batches {
        removed_batches.clear();
    }
    if has_removed_batches && !params.pool.entries.is_empty() {
        let live_batches: HashSet<(usize, u64)> = params
            .batch_q
            .iter()
            .map(|b| (b.slot, b.batch_key))
            .collect();
        params.pool.entries.retain(|key, entry| {
            let keep = live_batches.contains(key);
            if !keep {
                synced_ext_rgba_sigs.remove(&entry.handle.id());
            }
            keep
        });
    }

    for (&(slot, _), entry) in &params.pool.entries {
        let Some(current) = params.ext_materials.get(&entry.handle) else {
            continue;
        };
        let slot_env = slot_env_cache.entry(slot).or_insert_with(|| {
            resolve_slot_env(
                slot,
                &params.ao_registry,
                params.ao_bake_cache.as_deref(),
                params.weather_state.as_deref(),
                params.sun_state.as_deref(),
                params.prepass_state.as_deref(),
            )
        });
        let mut desired = current.extension.uniforms;
        let desired_ao_tex = apply_slot_env_to_uniforms(&mut desired, slot_env);
        sync_time_uniforms(&mut desired, elapsed_sec);
        let uv_spd = Vec2::new(desired.uv_scroll_params.x, desired.uv_scroll_params.y);
        let scroll_active = dt_sec > 0.0 && uv_spd.length_squared() > 1e-8;
        let rgba_sig = if has_dynamic_rgba {
            params.binary_hub.as_deref().map_or(0, |hub| {
                compute_material_dynamic_rgba_signature(
                    hub,
                    &current.base,
                    current.extension.alpha_texture.as_ref(),
                    None,
                )
            })
        } else {
            0
        };
        let rgba_dirty = rgba_sig > 0
            && synced_ext_rgba_sigs.insert(entry.handle.id(), rgba_sig) != Some(rgba_sig);

        if (desired != current.extension.uniforms
            || desired_ao_tex != current.extension.ao_bake_texture
            || scroll_active
            || rgba_dirty)
            && let Some(mut mat_mut) = params.ext_materials.get_mut(&entry.handle)
        {
            mat_mut.extension.uniforms = desired;
            mat_mut.extension.ao_bake_texture = desired_ao_tex;
            if scroll_active {
                mat_mut.base.uv_transform.translation =
                    (mat_mut.base.uv_transform.translation + uv_spd * dt_sec).rem_euclid(Vec2::ONE);
            }
        }
    }

    let any_highlight_active = params
        .visual_registry
        .as_deref()
        .is_some_and(crate::registry::NodeVisualRegistry::has_any_active_highlight);
    let any_isolation_candidate =
        any_highlight_active || !vf_receivers.is_empty() || !active_decals.is_empty();

    // Phase 2: Sync active `PbrExtendedMaterial` entities (O(1) skip for uniform shared batches,
    // COW isolation on highlight/VF/decal divergence, and re-batching when clear).
    for (entity, twin_ent, ext_mat_h, receiver_gt, receiver_tf, batch_opt) in &params.ext_q {
        if let Some(batch) = batch_opt
            && !batch.isolated
            && ext_mat_h.0.id() == batch.shared_id
        {
            if !any_isolation_candidate {
                continue;
            }
            let live_hl = if any_highlight_active {
                params
                    .visual_registry
                    .as_deref()
                    .filter(|reg| reg.slot_has_active_highlight(twin_ent.slot))
                    .and_then(|reg| reg.resolve_live_highlight(twin_ent.slot, &twin_ent.layer_id))
            } else {
                None
            };
            let hl_active = live_hl.is_some_and(|(rim, _)| rim.abs() > 1e-5);
            if !hl_active && vf_receivers.is_empty() && active_decals.is_empty() {
                continue;
            }
            let Some(current) = params.ext_materials.get(&ext_mat_h.0) else {
                continue;
            };
            let receiver_world_pos = receiver_gt
                .map(GlobalTransform::translation)
                .or_else(|| receiver_tf.map(|t| t.translation));
            let target = (twin_ent.slot, twin_ent.layer_id.as_str());
            let vf_hit = resolve_entity_vf_hit(
                &vf_receivers,
                params.vf_registry.as_deref_mut(),
                params.binary_hub.as_deref(),
                params.images.as_deref_mut(),
                current.extension.uniforms.params1.w,
                target,
                receiver_world_pos,
            );
            let decal_hit = resolve_entity_decal_hit(
                &active_decals,
                params.binary_hub.as_deref(),
                current.extension.uniforms.decal_meta.x,
                target,
                receiver_world_pos,
            );

            if !hl_active && vf_hit.is_none() && decal_hit.is_none() {
                continue;
            }

            let mut isolated_mat = current.clone();
            if let Some((live_rim, live_col)) = live_hl {
                isolated_mat.extension.uniforms.ao_bake_params.x = live_rim;
                isolated_mat.extension.uniforms.highlight_color = live_col;
            }
            if vf_hit.is_some() {
                let (vf_tex, _) =
                    apply_vf_hit_to_uniforms(&mut isolated_mat.extension.uniforms, vf_hit);
                isolated_mat.extension.vf_texture = vf_tex;
            }
            if decal_hit.is_some() {
                isolated_mat.extension.decal_texture =
                    apply_decal_hit_to_uniforms(&mut isolated_mat.extension.uniforms, decal_hit);
            }
            let priv_h = insert_ext_material_with_rgba_sig(
                &mut params.ext_materials,
                params.binary_hub.as_deref(),
                &mut synced_ext_rgba_sigs,
                isolated_mat,
            );
            let mut next_batch = *batch;
            next_batch.isolated = true;
            params
                .commands
                .entity(entity)
                .insert((MeshMaterial3d(priv_h), next_batch));
            continue;
        }

        let Some(current) = params.ext_materials.get(&ext_mat_h.0) else {
            continue;
        };
        let receiver_world_pos = receiver_gt
            .map(GlobalTransform::translation)
            .or_else(|| receiver_tf.map(|t| t.translation));
        let target = (twin_ent.slot, twin_ent.layer_id.as_str());

        let mut desired = current.extension.uniforms;
        let slot_env = slot_env_cache.entry(twin_ent.slot).or_insert_with(|| {
            resolve_slot_env(
                twin_ent.slot,
                &params.ao_registry,
                params.ao_bake_cache.as_deref(),
                params.weather_state.as_deref(),
                params.sun_state.as_deref(),
                params.prepass_state.as_deref(),
            )
        });

        let mut sel_rim = desired.ao_bake_params.x;
        if let Some(reg) = params.visual_registry.as_deref() {
            if any_highlight_active && reg.slot_has_active_highlight(twin_ent.slot) {
                if let Some((live_rim, live_col)) =
                    reg.resolve_live_highlight(twin_ent.slot, &twin_ent.layer_id)
                {
                    sel_rim = live_rim;
                    desired.highlight_color = live_col;
                }
            } else if reg.slot_interaction(twin_ent.slot).is_some() {
                sel_rim = 0.0;
            }
        }
        desired.ao_bake_params.x = sel_rim;
        let desired_ao_tex = apply_slot_env_to_uniforms(&mut desired, slot_env);

        let vf_hit = resolve_entity_vf_hit(
            &vf_receivers,
            params.vf_registry.as_deref_mut(),
            params.binary_hub.as_deref(),
            params.images.as_deref_mut(),
            desired.params1.w,
            target,
            receiver_world_pos,
        );
        let (desired_vf_tex, vf_rev) = apply_vf_hit_to_uniforms(&mut desired, vf_hit);

        let decal_hit = resolve_entity_decal_hit(
            &active_decals,
            params.binary_hub.as_deref(),
            desired.decal_meta.x,
            target,
            receiver_world_pos,
        );
        let desired_decal_tex = apply_decal_hit_to_uniforms(&mut desired, decal_hit);

        if let Some(batch) = batch_opt
            && batch.isolated
            && sel_rim.abs() <= 1e-5
            && desired.clip_and_vf_meta.x <= 1e-4
            && desired.clip_and_vf_meta.y <= 0.5
            && desired_vf_tex.is_none()
            && desired.decal_meta.z <= 0.5
            && desired_decal_tex.is_none()
            && let Some(pool_entry) = params.pool.entries.get(&(batch.slot, batch.batch_key))
            && pool_entry.handle.id() == batch.shared_id
            && params.ext_materials.contains(pool_entry.handle.id())
        {
            let mut next_batch = *batch;
            next_batch.isolated = false;
            synced_ext_rgba_sigs.remove(&ext_mat_h.0.id());
            params
                .commands
                .entity(entity)
                .insert((MeshMaterial3d(pool_entry.handle.clone()), next_batch));
            continue;
        }

        sync_time_uniforms(&mut desired, elapsed_sec);
        let uv_spd = Vec2::new(desired.uv_scroll_params.x, desired.uv_scroll_params.y);
        let scroll_active = dt_sec > 0.0 && uv_spd.length_squared() > 1e-8;
        let rgba_sig = if has_dynamic_rgba || vf_rev > 0 {
            let hub_sig = params.binary_hub.as_deref().map_or(0, |hub| {
                compute_material_dynamic_rgba_signature(
                    hub,
                    &current.base,
                    current.extension.alpha_texture.as_ref(),
                    desired_vf_tex.as_ref(),
                )
            });
            hub_sig.wrapping_add(vf_rev.wrapping_mul(0x517c_c1b7_2722_0a95))
        } else {
            0
        };
        let rgba_dirty = rgba_sig > 0
            && synced_ext_rgba_sigs.insert(ext_mat_h.0.id(), rgba_sig) != Some(rgba_sig);

        if (desired != current.extension.uniforms
            || desired_vf_tex != current.extension.vf_texture
            || desired_ao_tex != current.extension.ao_bake_texture
            || desired_decal_tex != current.extension.decal_texture
            || scroll_active
            || rgba_dirty)
            && let Some(mut mat_mut) = params.ext_materials.get_mut(&ext_mat_h.0)
        {
            mat_mut.extension.uniforms = desired;
            mat_mut.extension.vf_texture = desired_vf_tex;
            mat_mut.extension.ao_bake_texture = desired_ao_tex;
            mat_mut.extension.decal_texture = desired_decal_tex;
            if scroll_active {
                mat_mut.base.uv_transform.translation =
                    (mat_mut.base.uv_transform.translation + uv_spd * dt_sec).rem_euclid(Vec2::ONE);
            }
        }
    }

    // Phase 3: Upgrade newly spawned entities from `StandardMaterial` to canonical or COW
    // `PbrExtendedMaterial` (excluding `Map3dRegionVisualPart` entities mutated directly).
    for (entity, pending, mesh3d, std_mat_h, pending_gt, pending_tf, map3d_part) in
        &params.pending_q
    {
        if params.water_registry.contains(std_mat_h.0.id()) {
            params
                .commands
                .entity(entity)
                .remove::<PendingPbrExtUpgrade>();
            continue;
        }
        let Some(base) = params.std_materials.get(&std_mat_h.0) else {
            continue;
        };
        if base.normal_map_texture.is_some()
            && let Some(m) = mesh3d
            && let Some(mut mesh) = params.meshes.get_mut(&m.0)
            && matches!(mesh.try_attribute_option(Mesh::ATTRIBUTE_TANGENT), Ok(None))
        {
            let _ = mesh.generate_tangents();
        }

        let slot_env = slot_env_cache.entry(pending.slot).or_insert_with(|| {
            resolve_slot_env(
                pending.slot,
                &params.ao_registry,
                params.ao_bake_cache.as_deref(),
                params.weather_state.as_deref(),
                params.sun_state.as_deref(),
                params.prepass_state.as_deref(),
            )
        });
        let mut sel_rim = pending.extension.uniforms.ao_bake_params.x;
        let mut highlight_color = pending.extension.uniforms.highlight_color;
        if let Some(reg) = params.visual_registry.as_deref() {
            if any_highlight_active && reg.slot_has_active_highlight(pending.slot) {
                if let Some((live_rim, live_col)) =
                    reg.resolve_live_highlight(pending.slot, &pending.node_id)
                {
                    sel_rim = live_rim;
                    highlight_color = live_col;
                }
            } else if reg.slot_interaction(pending.slot).is_some() {
                sel_rim = 0.0;
            }
        }
        let receiver_pos = pending_gt
            .map(GlobalTransform::translation)
            .or_else(|| pending_tf.map(|t| t.translation));
        let pending_target = (pending.slot, pending.node_id.as_str());
        let decal_hit = resolve_entity_decal_hit(
            &active_decals,
            params.binary_hub.as_deref(),
            pending.extension.uniforms.decal_meta.x,
            pending_target,
            receiver_pos,
        );

        let mut ecmd = params.commands.entity(entity);
        ecmd.remove::<MeshMaterial3d<StandardMaterial>>()
            .remove::<PendingPbrExtUpgrade>();

        if map3d_part.is_some() {
            let mut ext = pending.extension.clone();
            ext.uniforms.ao_bake_params.x = sel_rim;
            ext.uniforms.highlight_color = highlight_color;
            ext.ao_bake_texture = apply_slot_env_to_uniforms(&mut ext.uniforms, slot_env);
            ext.decal_texture = apply_decal_hit_to_uniforms(&mut ext.uniforms, decal_hit);
            let ext_handle = insert_ext_material_with_rgba_sig(
                &mut params.ext_materials,
                params.binary_hub.as_deref(),
                &mut synced_ext_rgba_sigs,
                PbrExtendedMaterial {
                    base: base.clone(),
                    extension: ext,
                },
            );
            ecmd.insert(MeshMaterial3d(ext_handle));
        } else {
            let batch_key = compute_pbr_ext_batch_key(base, &pending.extension);
            let need_create = !params
                .pool
                .entries
                .get(&(pending.slot, batch_key))
                .is_some_and(|e| params.ext_materials.contains(e.handle.id()));
            if need_create {
                let mut canon_ext = pending.extension.clone();
                canon_ext.ao_bake_texture =
                    apply_slot_env_to_uniforms(&mut canon_ext.uniforms, slot_env);
                canon_ext.uniforms.ao_bake_params.x = 0.0;
                canon_ext.uniforms.highlight_color = Vec4::ZERO;
                canon_ext.uniforms.clip_planes = [Vec4::ZERO; 4];
                canon_ext.uniforms.clip_and_vf_meta = Vec4::ZERO;
                canon_ext.uniforms.vf_view_proj = Mat4::IDENTITY;
                canon_ext.uniforms.vf_extra_view_projs = [Mat4::IDENTITY; 3];
                canon_ext.uniforms.vf_extra_metas = [Vec4::ZERO; 3];
                canon_ext.uniforms.vf_uv_rects = [Vec4::new(0.0, 0.0, 1.0, 1.0); 4];
                canon_ext.uniforms.decal_meta.y = 0.0;
                canon_ext.uniforms.decal_meta.z = 0.0;
                canon_ext.uniforms.decal_world_to_local = Mat4::IDENTITY;
                canon_ext.vf_texture = None;
                canon_ext.decal_texture = None;
                sync_time_uniforms(&mut canon_ext.uniforms, elapsed_sec);
                let shared_h = insert_ext_material_with_rgba_sig(
                    &mut params.ext_materials,
                    params.binary_hub.as_deref(),
                    &mut synced_ext_rgba_sigs,
                    PbrExtendedMaterial {
                        base: base.clone(),
                        extension: canon_ext,
                    },
                );
                params.pool.entries.insert(
                    (pending.slot, batch_key),
                    SharedPbrExtPoolEntry { handle: shared_h },
                );
            }
            let shared_h = params.pool.entries[&(pending.slot, batch_key)]
                .handle
                .clone();
            let shared_id = shared_h.id();
            let vf_hit = resolve_entity_vf_hit(
                &vf_receivers,
                params.vf_registry.as_deref_mut(),
                params.binary_hub.as_deref(),
                params.images.as_deref_mut(),
                pending.extension.uniforms.params1.w,
                pending_target,
                receiver_pos,
            );

            if sel_rim.abs() > 1e-5 || decal_hit.is_some() || vf_hit.is_some() {
                let mut priv_ext = pending.extension.clone();
                priv_ext.ao_bake_texture =
                    apply_slot_env_to_uniforms(&mut priv_ext.uniforms, slot_env);
                priv_ext.uniforms.ao_bake_params.x = sel_rim;
                priv_ext.uniforms.highlight_color = highlight_color;
                priv_ext.decal_texture =
                    apply_decal_hit_to_uniforms(&mut priv_ext.uniforms, decal_hit);
                if vf_hit.is_some() {
                    let (vf_tex, _) = apply_vf_hit_to_uniforms(&mut priv_ext.uniforms, vf_hit);
                    priv_ext.vf_texture = vf_tex;
                }
                sync_time_uniforms(&mut priv_ext.uniforms, elapsed_sec);
                let priv_h = insert_ext_material_with_rgba_sig(
                    &mut params.ext_materials,
                    params.binary_hub.as_deref(),
                    &mut synced_ext_rgba_sigs,
                    PbrExtendedMaterial {
                        base: base.clone(),
                        extension: priv_ext,
                    },
                );
                ecmd.insert((
                    MeshMaterial3d(priv_h),
                    SharedPbrExtBatch {
                        slot: pending.slot,
                        batch_key,
                        shared_id,
                        isolated: true,
                    },
                ));
            } else {
                ecmd.insert((
                    MeshMaterial3d(shared_h),
                    SharedPbrExtBatch {
                        slot: pending.slot,
                        batch_key,
                        shared_id,
                        isolated: false,
                    },
                ));
            }
        }

        if let Some(lm) = pending.lightmap.as_ref()
            && mesh3d
                .and_then(|m| params.meshes.get(&m.0))
                .is_some_and(mesh_has_uv1)
        {
            ecmd.insert(lm.clone());
        }
    }

    if has_dynamic_rgba && let Some(hub) = params.binary_hub.as_deref() {
        for std_mat_h in &params.std_q {
            let Some(std_mat) = params.std_materials.get(&std_mat_h.0) else {
                continue;
            };
            let rgba_sig = compute_material_dynamic_rgba_signature(hub, std_mat, None, None);
            if rgba_sig > 0
                && synced_std_rgba_sigs.insert(std_mat_h.0.id(), rgba_sig) != Some(rgba_sig)
            {
                let _ = params.std_materials.get_mut(&std_mat_h.0);
            }
        }
    }

    synced_ext_rgba_sigs.retain(|id, _| params.ext_materials.contains(*id));
}

/// Spawns `Water`, `ShallowWater`, `Terrain`, `VegetationBrush`, and `MaterialBrush` nodes.
pub fn spawn_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    match ctx.node.kind {
        TwinNodeKind::Water => water::spawn_water_node(ctx),
        TwinNodeKind::ShallowWater => shallow_water::spawn_shallow_water_node(ctx),
        TwinNodeKind::Terrain => terrain::spawn_terrain_node(ctx),
        TwinNodeKind::VegetationBrush => vegetation::spawn_vegetation_brush_node(ctx),
        TwinNodeKind::MaterialBrush => terrain::spawn_material_brush_node(ctx),
        _ => NodeSpawnOutcome::FallbackProxy,
    }
}

#[cfg(test)]
mod tests {
    use bevy::{asset::io::memory::Dir, camera::visibility::RenderLayers};
    use digitaltwin_scene::{
        TwinBrushStroke, TwinMaterialKind, TwinOutflowPoint, TwinPbrMaterialConfig, TwinPropValue,
        TwinSceneDocument, TwinTerrainFlattenZone, TwinVegetationInstance, TwinWaterKind,
        TwinWaterMaterialConfig, TwinWaterWaveKind,
    };

    use super::*;
    use crate::registry::NodeVisualRegistry;

    fn spawn_all_m32_node_kinds_helper(_unused: bool) {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<BinaryAssetHub>()
            .init_resource::<NodeVisualRegistry>()
            .add_plugins(MaterialsPlugin);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();

        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir);
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("tex/albedo.png".to_owned(), (2, 2, vec![220; 16]));
        hub.ingest_pending_assets(
            &mut HashMap::new(),
            &pending_rgba,
            None,
            &mut app.world_mut().resource_mut::<Assets<Image>>(),
        );

        let mat_pbr = TwinMaterialDef {
            id: "pbr-1".to_owned(),
            name: "Concrete".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some("tex/albedo.png".to_owned()),
                roughness: 0.4,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mat_water = TwinMaterialDef {
            id: "water-1".to_owned(),
            name: "Lake".to_owned(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig::default()),
            ..TwinMaterialDef::default()
        };
        let doc = TwinSceneDocument::default();
        let mut mat_map = HashMap::new();
        mat_map.insert(mat_pbr.id.as_str(), &mat_pbr);
        mat_map.insert(mat_water.id.as_str(), &mat_water);

        let nodes = vec![
            TwinSceneNode {
                id: "water-node".to_owned(),
                kind: TwinNodeKind::Water,
                material_id: Some("water-1".to_owned()),
                payload: Some(TwinNodePayload::Water {
                    water_kind: TwinWaterKind::Ocean,
                    wave_kind: TwinWaterWaveKind::Fft,
                    size_x: 40.0,
                    size_z: 40.0,
                    subdivisions: 8,
                    use_curve: false,
                    points: vec![],
                    width_ratio: 1.0,
                    smoothness: 1.0,
                    closed: false,
                    ssr_thickness: 2.0,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "shallow-node".to_owned(),
                kind: TwinNodeKind::ShallowWater,
                payload: Some(TwinNodePayload::ShallowWater {
                    sim_width: 24.0,
                    sim_length: 24.0,
                    precision: 1.5,
                    update_speed: 1.0,
                    running: true,
                    refraction_color: "#1b6b84".to_owned(),
                    scatter_color: "#0e4d64".to_owned(),
                    max_transparent_depth: 6.0,
                    foam_enabled: true,
                    outflow_points: vec![TwinOutflowPoint::default()],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "terrain-node".to_owned(),
                kind: TwinNodeKind::Terrain,
                material_id: Some("pbr-1".to_owned()),
                payload: Some(TwinNodePayload::Terrain {
                    width: 60.0,
                    height: 60.0,
                    subdivisions: 12,
                    heightmap_url: None,
                    flatten_zones: vec![TwinTerrainFlattenZone::default()],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "veg-node".to_owned(),
                kind: TwinNodeKind::VegetationBrush,
                payload: Some(TwinNodePayload::VegetationBrush {
                    brush_radius: 10.0,
                    density: 1.0,
                    size_min: 0.8,
                    size_max: 1.2,
                    rot_min_deg: 0.0,
                    rot_max_deg: 360.0,
                    lod_distance: 80.0,
                    cull_distance: 200.0,
                    instances: vec![TwinVegetationInstance::default()],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "brush-node".to_owned(),
                kind: TwinNodeKind::MaterialBrush,
                payload: Some(TwinNodePayload::MaterialBrush {
                    brush_radius: 3.0,
                    target_material_id: Some("pbr-1".to_owned()),
                    strokes: vec![TwinBrushStroke {
                        points: vec![[0.0, 0.0, 0.0], [8.0, 0.0, 4.0]],
                        radius: 2.5,
                        strength: 0.9,
                    }],
                }),
                ..TwinSceneNode::default()
            },
        ];

        for node in &nodes {
            let mut meshes = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Mesh>>());
            let mut mats =
                std::mem::take(&mut *app.world_mut().resource_mut::<Assets<StandardMaterial>>());
            let mut reg =
                std::mem::take(&mut *app.world_mut().resource_mut::<NodeVisualRegistry>());
            let outcome = {
                let mut commands = app.world_mut().commands();
                let mut ctx = NodeSpawnContext {
                    slot: 0,
                    render_layer: RenderLayers::layer(0),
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
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut mats,
                    binary_hub: Some(&hub),
                    visual_registry: &mut reg,
                    fx_diagnostics: None,
                };
                spawn_node(&mut ctx)
            };
            *app.world_mut().resource_mut::<Assets<Mesh>>() = meshes;
            *app.world_mut().resource_mut::<Assets<StandardMaterial>>() = mats;
            *app.world_mut().resource_mut::<NodeVisualRegistry>() = reg;
            assert_eq!(
                outcome,
                NodeSpawnOutcome::Handled,
                "node {} handled",
                node.id
            );
        }

        app.update();
        let reg = app.world().resource::<NodeVisualRegistry>();
        assert!(reg.get(0, "water-node").is_some());
        assert!(reg.get(0, "shallow-node").is_some());
        assert!(reg.get(0, "terrain-node").is_some());
        assert!(reg.get(0, "veg-node").is_some());
        assert!(reg.get(0, "brush-node").is_some());
    }

    #[test]
    fn materials_plugin_alone_spawns_all_m32_node_kinds_under_minimal_plugins() {
        spawn_all_m32_node_kinds_helper(false);
    }

    #[test]
    fn resolve_node_material_queues_water_material_and_applies_pbr_10_sections() {
        let mut mats = Assets::<StandardMaterial>::default();
        let water_def = TwinMaterialDef {
            id: "spring-water".to_owned(),
            name: "Spring Water".to_owned(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig::default()),
            ..TwinMaterialDef::default()
        };
        let mut mat_map = HashMap::new();
        mat_map.insert(water_def.id.as_str(), &water_def);

        let node = TwinSceneNode {
            id: "water-prim".to_owned(),
            kind: TwinNodeKind::Primitive,
            material_id: Some("spring-water".to_owned()),
            ..TwinSceneNode::default()
        };
        let handle = resolve_node_material(
            &MaterialResolveInput {
                node: &node,
                material_map: &mat_map,
                is_night: false,
                weather_mods: SlotSurfaceModifiers::default(),
                selected: false,
                hovered: false,
                binary_hub: None,
            },
            &mut mats,
        );
        let std_mat = mats.get(&handle).expect("water fallback material created");
        assert_eq!(std_mat.alpha_mode, AlphaMode::Blend);

        let mut reg = water::WaterStandardMaterialRegistry::default();
        reg.drain_pending_matching(Some(&mats));
        assert!(reg.get(handle.id()).is_some());
    }

    #[test]
    fn node_prop_bool_normalizes_case_and_whitespace() {
        let mut node = TwinSceneNode::default();
        node.extra_props
            .insert("onlyAtNight".into(), TwinPropValue::Str("FALSE".into()));
        assert!(!node_prop_bool(&node, &["onlyAtNight"], true));

        node.extra_props
            .insert("onlyAtNight".into(), TwinPropValue::Str(" True ".into()));
        assert!(node_prop_bool(&node, &["onlyAtNight"], false));

        node.extra_props
            .insert("onlyAtNight".into(), TwinPropValue::Str("0".into()));
        assert!(!node_prop_bool(&node, &["onlyAtNight"], true));

        node.extra_props
            .insert("onlyAtNight".into(), TwinPropValue::Str("1".into()));
        assert!(node_prop_bool(&node, &["onlyAtNight"], false));
    }

    #[test]
    fn sync_pbr_ext_runtime_guards_lightmap_on_uv1_and_skips_water_promotion() {
        use bevy::pbr::Lightmap;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<PbrExtendedMaterial>>();

        let ao_def = TwinMaterialDef {
            id: "ao-1".into(),
            name: "AO".into(),
            kind: TwinMaterialKind::AoRegion,
            ao_region: Some(digitaltwin_scene::TwinAoRegionConfig {
                center: [1.0, 2.0, 3.0],
                size: [8.0, 8.0, 8.0],
                intensity: 1.5,
                radius: 2.0,
            }),
            ..TwinMaterialDef::default()
        };
        let mut ao_reg = AoRegionRegistry::default();
        ao_reg.sync_slot_from_materials(0, &[ao_def]);
        app.insert_resource(ao_reg);

        let no_uv1_mesh = {
            let mut m = Mesh::from(Cuboid::new(1.0, 1.0, 1.0));
            m.remove_attribute(Mesh::ATTRIBUTE_UV_1);
            app.world_mut().resource_mut::<Assets<Mesh>>().add(m)
        };
        let with_uv1_mesh = {
            let mut m = Mesh::from(Cuboid::new(1.0, 1.0, 1.0));
            let count = m.count_vertices();
            m.insert_attribute(Mesh::ATTRIBUTE_UV_1, vec![[0.5_f32, 0.5_f32]; count]);
            app.world_mut().resource_mut::<Assets<Mesh>>().add(m)
        };

        let water_def = TwinMaterialDef {
            id: "spring-water".to_owned(),
            name: "Spring Water".to_owned(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig::default()),
            ..TwinMaterialDef::default()
        };
        let mut water_map = HashMap::new();
        water_map.insert(water_def.id.as_str(), &water_def);
        let water_node = TwinSceneNode {
            id: "water-surf".into(),
            kind: TwinNodeKind::Primitive,
            material_id: Some("spring-water".into()),
            ..TwinSceneNode::default()
        };

        let (std_no_uv1, std_uv1, std_water) = {
            let mut mats = app.world_mut().resource_mut::<Assets<StandardMaterial>>();
            let std_water = resolve_node_material(
                &MaterialResolveInput {
                    node: &water_node,
                    material_map: &water_map,
                    is_night: false,
                    weather_mods: SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    binary_hub: None,
                },
                &mut mats,
            );
            (
                mats.add(StandardMaterial::default()),
                mats.add(StandardMaterial::default()),
                std_water,
            )
        };

        let mut water_reg = water::WaterStandardMaterialRegistry::default();
        water_reg.drain_pending_matching(Some(app.world().resource::<Assets<StandardMaterial>>()));
        app.insert_resource(water_reg);

        let lm = Lightmap {
            image: Handle::default(),
            uv_rect: Rect::new(0.0, 0.0, 1.0, 1.0),
            bicubic_sampling: false,
        };
        let e_no_uv1 = app
            .world_mut()
            .spawn((
                crate::scene3d::TwinSceneEntity {
                    slot: 0,
                    layer_id: "wall-no-uv1".into(),
                    is_root: true,
                },
                Mesh3d(no_uv1_mesh),
                MeshMaterial3d(std_no_uv1),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "wall-no-uv1".into(),
                    extension: PbrSurfaceExtension::default(),
                    lightmap: Some(lm.clone()),
                },
            ))
            .id();
        let e_uv1 = app
            .world_mut()
            .spawn((
                crate::scene3d::TwinSceneEntity {
                    slot: 0,
                    layer_id: "wall-uv1".into(),
                    is_root: true,
                },
                Mesh3d(with_uv1_mesh),
                MeshMaterial3d(std_uv1),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "wall-uv1".into(),
                    extension: PbrSurfaceExtension::default(),
                    lightmap: Some(lm),
                },
            ))
            .id();
        let e_water = app
            .world_mut()
            .spawn((
                crate::scene3d::TwinSceneEntity {
                    slot: 0,
                    layer_id: "water-surf".into(),
                    is_root: true,
                },
                MeshMaterial3d(std_water),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "water-surf".into(),
                    extension: PbrSurfaceExtension::default(),
                    lightmap: None,
                },
            ))
            .id();

        app.update();

        assert!(
            app.world().entity(e_no_uv1).get::<Lightmap>().is_none(),
            "mesh without UV_1 must NOT attach Lightmap"
        );
        let ext_h = app
            .world()
            .entity(e_no_uv1)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("upgraded to PbrExtendedMaterial")
            .clone();
        let ext_mat = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&ext_h.0)
            .expect("PbrExtendedMaterial asset exists");
        assert_eq!(ext_mat.extension.uniforms.ao_meta.x, 1.0);
        assert_eq!(ext_mat.extension.uniforms.ao_centers_radius[0].x, 1.0);

        assert!(
            app.world().entity(e_uv1).get::<Lightmap>().is_some(),
            "mesh with UV_1 must attach Lightmap"
        );
        assert!(
            app.world()
                .entity(e_water)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .is_none(),
            "Water StandardMaterial must stay eligible for WaterStandardMaterialRegistry"
        );
    }

    #[test]
    fn pending_pbr_ext_upgrade_honors_receive_puddles_aliases() {
        let mut node = TwinSceneNode {
            id: "road-1".into(),
            kind: TwinNodeKind::Primitive,
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("receivePuddles".into(), TwinPropValue::Bool(false));

        let mat_map = HashMap::new();
        let input = MaterialResolveInput {
            node: &node,
            material_map: &mat_map,
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            binary_hub: None,
        };
        let upgrade =
            build_pending_pbr_ext_upgrade(0, &input, &[]).expect("pending PBR extension upgrade");
        assert_eq!(upgrade.extension.uniforms.params1.y, 0.0);
    }

    #[test]
    fn sync_pbr_ext_runtime_falls_back_to_projector_world_pos_toward_receiver() {
        use crate::plotting::video_fusion::{VideoFusionProjector, VideoFusionRegistry};
        use digitaltwin_scene::TwinVideoFusionKind;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<PbrExtendedMaterial>>();

        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let proj_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut vf_reg = VideoFusionRegistry::default();
        vf_reg.projectors.insert(
            (0, "video-proj-1".to_owned()),
            VideoFusionProjector {
                slot: 0,
                node_id: "video-proj-1".to_owned(),
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: vec!["wall-receiver".to_owned()],
                active_receiver_ids: vec!["wall-receiver".to_owned()],
                fov: 45.0,
                size: [8.0, 4.5],
                near: 0.5,
                far: 40.0,
                depth_bias: 0.002,
                video_url: String::new(),
                protocol_type: None,
                rtsp_transport: None,
                allow_h265: false,
                alpha: 0.9,
                alpha_map_url: None,
                camera_pose: None,
                world_position: [0.0, 2.0, 6.0],
                material: proj_mat,
            },
        );
        app.insert_resource(vf_reg);

        let mut ext = PbrSurfaceExtension::default();
        ext.uniforms.params1.w = 1.0; // receive_video_fusion enabled
        let receiver_pos = Vec3::new(0.0, 1.5, 0.0);
        let receiver_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "wall-receiver".into(),
                    is_root: true,
                },
                Transform::from_translation(receiver_pos),
                GlobalTransform::from_translation(receiver_pos),
                MeshMaterial3d(std_mat),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "wall-receiver".into(),
                    extension: ext,
                    lightmap: None,
                },
            ))
            .id();

        // Tick 1 upgrades PendingPbrExtUpgrade -> PbrExtendedMaterial; Tick 2 syncs vf_view_proj.
        app.update();
        app.update();

        let ext_h = app
            .world()
            .entity(receiver_e)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("upgraded to PbrExtendedMaterial")
            .clone();
        let ext_mat = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&ext_h.0)
            .expect("PbrExtendedMaterial asset exists");

        assert_eq!(ext_mat.extension.uniforms.clip_and_vf_meta.y, 1.0);
        // Projecting receiver center [0, 1.5, 0] from [0, 2, 6] -> [0, 1.5, 0] should land at NDC (0, 0).
        let clip = ext_mat.extension.uniforms.vf_view_proj * receiver_pos.extend(1.0);
        assert!(
            clip.w > 0.0,
            "receiver center must be in front of projector"
        );
        let ndc = clip.truncate() / clip.w;
        assert!(
            ndc.x.abs() < 1e-4 && ndc.y.abs() < 1e-4 && ndc.z >= 0.0 && ndc.z <= 1.0,
            "expected receiver center at NDC (0, 0), got {ndc:?}"
        );
    }

    #[test]
    fn sync_pbr_ext_runtime_auto_discovered_receiver_binds_vf_view_proj_and_texture() {
        use crate::plotting::video_fusion::{
            VideoFusionProjector, VideoFusionRegistry, filter_video_fusion_receivers,
        };
        use digitaltwin_scene::TwinVideoFusionKind;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<PbrExtendedMaterial>>();

        let mut ground = TwinSceneNode {
            id: "ground-prim".into(),
            kind: TwinNodeKind::Primitive,
            position: [2.0, 0.0, 0.0],
            ..TwinSceneNode::default()
        };
        ground
            .extra_props
            .insert("receiveVideoFusion".into(), TwinPropValue::Bool(true));

        let twin_doc = TwinSceneDocument {
            nodes: vec![ground.clone()],
            ..TwinSceneDocument::default()
        };
        let active_receivers = filter_video_fusion_receivers(&twin_doc, &[]);
        assert_eq!(active_receivers, vec!["ground-prim".to_owned()]);

        let mat_map = HashMap::new();
        let upgrade = build_pending_pbr_ext_upgrade(
            0,
            &MaterialResolveInput {
                node: &ground,
                material_map: &mat_map,
                is_night: false,
                weather_mods: SlotSurfaceModifiers::default(),
                selected: false,
                hovered: false,
                binary_hub: None,
            },
            &[],
        )
        .expect("pending upgrade");

        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let proj_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let video_url = "/kits/assets/demo.mp4".to_owned();
        let mut vf_reg = VideoFusionRegistry::default();
        vf_reg.projectors.insert(
            (0, "video-proj-auto".to_owned()),
            VideoFusionProjector {
                slot: 0,
                node_id: "video-proj-auto".to_owned(),
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: Vec::new(),
                active_receiver_ids: active_receivers,
                fov: 45.0,
                size: [8.0, 4.5],
                near: 0.5,
                far: 200.0,
                depth_bias: 0.01,
                video_url: video_url.clone(),
                protocol_type: None,
                rtsp_transport: None,
                allow_h265: false,
                alpha: 0.9,
                alpha_map_url: None,
                camera_pose: None,
                world_position: [2.0, 1.0, 0.0],
                material: proj_mat,
            },
        );
        app.insert_resource(vf_reg);

        let dir = Dir::default();
        let hub = BinaryAssetHub::with_dir(dir);
        app.insert_resource(hub);

        let receiver_pos = Vec3::from_array(ground.position);
        let receiver_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "ground-prim".into(),
                    is_root: true,
                },
                Transform::from_translation(receiver_pos),
                GlobalTransform::from_translation(receiver_pos),
                MeshMaterial3d(std_mat),
                upgrade,
            ))
            .id();

        // Tick 1 upgrades PendingPbrExtUpgrade -> PbrExtendedMaterial; Tick 2 binds vf_view_proj (texture still None).
        app.update();
        app.update();

        let ext_h = app
            .world()
            .entity(receiver_e)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("upgraded to PbrExtendedMaterial")
            .clone();
        {
            let ext_mat = app
                .world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(&ext_h.0)
                .expect("PbrExtendedMaterial asset exists");
            assert_eq!(ext_mat.extension.uniforms.clip_and_vf_meta.y, 1.0);
            assert!(ext_mat.extension.vf_texture.is_none());
        }

        // Now ingest the video frame image into BinaryAssetHub; Tick 3 must bind vf_texture cleanly.
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert(video_url, (2, 2, vec![255; 16]));
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
            });
        app.update();

        let ext_mat = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&ext_h.0)
            .expect("PbrExtendedMaterial asset exists");
        assert_eq!(ext_mat.extension.uniforms.clip_and_vf_meta.y, 1.0);
        assert!(
            ext_mat.extension.vf_texture.is_some(),
            "vf_texture must bind once BinaryAssetHub::resolve_image returns Some"
        );
        let clip = ext_mat.extension.uniforms.vf_view_proj * receiver_pos.extend(1.0);
        assert!(clip.w > 0.0);
        let ndc = clip.truncate() / clip.w;
        assert!(ndc.x.abs() < 1e-4 && ndc.y.abs() < 1e-4);
    }

    #[test]
    fn sync_pbr_ext_runtime_generates_tangents_for_normal_mapped_primitives() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, MaterialsPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<PbrExtendedMaterial>>();

        let cuboid_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(2.0, 2.0, 2.0)));
        assert!(
            app.world()
                .resource::<Assets<Mesh>>()
                .get(&cuboid_h)
                .expect("cuboid")
                .attribute(Mesh::ATTRIBUTE_TANGENT)
                .is_none()
        );

        let dummy_normal = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(Image::default());
        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                normal_map_texture: Some(dummy_normal),
                ..default()
            });

        let entity = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "brick-box".into(),
                    is_root: true,
                },
                Mesh3d(cuboid_h.clone()),
                MeshMaterial3d(std_mat),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "brick-box".into(),
                    extension: PbrSurfaceExtension::default(),
                    lightmap: None,
                },
            ))
            .id();

        app.update();

        assert!(
            app.world()
                .entity(entity)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .is_some()
        );
        assert!(
            app.world()
                .resource::<Assets<Mesh>>()
                .get(&cuboid_h)
                .expect("cuboid")
                .attribute(Mesh::ATTRIBUTE_TANGENT)
                .is_some(),
            "sync_pbr_ext_runtime must generate tangents for normal-mapped primitive meshes"
        );
    }

    #[test]
    fn sync_pbr_ext_runtime_reprepares_material_when_streaming_video_rgba_frame_updates() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), MaterialsPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<Image>()
            .init_asset::<PbrExtendedMaterial>();
        app.init_resource::<BinaryAssetHub>();

        let hud_url = "/kits/whaletwin/assets/map-realistic-hud.webm".to_owned();
        let frame0 = HashMap::from([(hud_url.clone(), (2_u32, 2_u32, vec![120_u8; 16]))]);
        let tex_handle = app
            .world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                hub.ingest_pending_assets(&mut HashMap::new(), &frame0, None, &mut images);
                hub.resolve_image(&hud_url, false)
                    .expect("initial video frame handle")
            });

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Plane3d::default().mesh().size(12.3, 12.3)));
        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color_texture: Some(tex_handle),
                unlit: true,
                alpha_mode: AlphaMode::Blend,
                ..default()
            });
        let entity = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "node-realistic-map-hud".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h),
                MeshMaterial3d(std_mat),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "node-realistic-map-hud".into(),
                    extension: PbrSurfaceExtension::default(),
                    lightmap: None,
                },
            ))
            .id();

        // Tick 1: upgrades entity to PbrExtendedMaterial (`AssetEvent::Added`).
        app.update();
        let ext_mat_id = app
            .world()
            .entity(entity)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("upgraded to PbrExtendedMaterial")
            .0
            .id();

        // Tick 2 without new video frames: must NOT emit spurious `AssetEvent::Modified`.
        app.update();
        {
            let events = app
                .world()
                .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>();
            let mut cursor = events.get_cursor();
            let modified_idle = cursor
                .read(events)
                .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == ext_mat_id));
            assert!(
                !modified_idle,
                "idle frame without new video RGBA upload must not re-prepare PbrExtendedMaterial"
            );
        }

        // Tick 3: upload next `.webm` RGBA frame in place; `sync_pbr_ext_runtime` must emit
        // `AssetEvent::Modified` on `ext_mat_id` so Bevy re-binds the material's `wgpu::BindGroup`
        // to the newly recreated `GpuImage` `TextureView` without respawning `entity`.
        let frame1 = HashMap::from([(hud_url, (2_u32, 2_u32, vec![240_u8; 16]))]);
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                hub.ingest_pending_assets(&mut HashMap::new(), &frame1, None, &mut images);
            });
        app.update();

        let events = app
            .world()
            .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>();
        let mut cursor = events.get_cursor();
        let modified_on_video_frame = cursor
            .read(events)
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == ext_mat_id));
        assert!(
            modified_on_video_frame,
            "in-place .webm RGBA frame update must touch PbrExtendedMaterial so GPU bind group refreshes"
        );
    }

    #[test]
    fn sync_pbr_ext_runtime_projects_active_decal_only_when_receive_decals_enabled() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), MaterialsPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<Image>()
            .init_asset::<PbrExtendedMaterial>();
        app.init_resource::<BinaryAssetHub>();

        let decal_url = "/kits/materials/textures/maple_decal.webp".to_owned();
        let tex_bytes = HashMap::from([(decal_url.clone(), (2_u32, 2_u32, vec![255_u8; 16]))]);
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                hub.ingest_pending_assets(&mut HashMap::new(), &tex_bytes, None, &mut images);
            });

        let box_size = Vec3::new(12.0, 4.8, 12.0);
        let world_m = Mat4::from_scale_rotation_translation(
            box_size,
            Quat::IDENTITY,
            Vec3::new(0.0, 0.3, 0.0),
        );
        app.world_mut().spawn((
            TwinSceneEntity {
                slot: 0,
                layer_id: "node-decal-1".into(),
                is_root: true,
            },
            DecalProjectorVolume {
                slot: 0,
                node_id: "node-decal-1".into(),
                target_mesh_id: None,
                texture_url: decal_url,
                opacity: 0.9,
                box_size,
                fallback_box_from_world: world_m.inverse(),
                fallback_center: Vec3::new(0.0, 0.3, 0.0),
                bounding_radius: 10.0,
            },
            Transform::from_xyz(0.0, 0.3, 0.0),
            Visibility::Inherited,
        ));

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut ext_on = PbrSurfaceExtension::default();
        ext_on.uniforms.decal_meta.x = 1.0;
        let receiver_on = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "rock-on".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h.clone()),
                MeshMaterial3d(std_mat.clone()),
                Transform::from_xyz(0.0, 0.0, 0.0),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "rock-on".into(),
                    extension: ext_on,
                    lightmap: None,
                },
            ))
            .id();

        let mut ext_off = PbrSurfaceExtension::default();
        ext_off.uniforms.decal_meta.x = 0.0;
        let receiver_off = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "rock-off".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h),
                MeshMaterial3d(std_mat),
                Transform::from_xyz(0.0, 0.0, 0.0),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "rock-off".into(),
                    extension: ext_off,
                    lightmap: None,
                },
            ))
            .id();

        app.update();

        let ext_mats = app.world().resource::<Assets<PbrExtendedMaterial>>();
        let on_h = app
            .world()
            .entity(receiver_on)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("receiver_on upgraded");
        let on_mat = ext_mats.get(&on_h.0).expect("on_mat");
        assert!((on_mat.extension.uniforms.decal_meta.x - 1.0).abs() < 1e-4);
        assert!((on_mat.extension.uniforms.decal_meta.z - 1.0).abs() < 1e-4);
        assert!(on_mat.extension.decal_texture.is_some());

        let off_h = app
            .world()
            .entity(receiver_off)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("receiver_off upgraded");
        let off_mat = ext_mats.get(&off_h.0).expect("off_mat");
        assert_eq!(off_mat.extension.uniforms.decal_meta.x, 0.0);
        assert_eq!(off_mat.extension.uniforms.decal_meta.z, 0.0);
        assert!(off_mat.extension.decal_texture.is_none());
    }

    #[test]
    fn identical_parametric_primitives_share_mesh_and_pbr_ext_with_cow_highlight_and_clipping() {
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CanvasDocument, RenderMode, SceneView, TwinNodeKind,
            TwinNodePayload, TwinPrimitiveShape, TwinSceneDocument, TwinSceneNode, ZoomMode,
        };

        use crate::{
            models::clipping::{ClipLeafTarget, ClipPlaneCutter, sync_clipping_planes},
            postfx::{Light3dRuntimeState, SceneRuntimeClock},
            scene3d::{
                Scene3dSyncContext, SyncedRevisions, TwinSceneEntity, sync_slot_3d_with_context,
            },
            surface::TwinSurfaceState,
        };

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), MaterialsPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<crate::models::clipping::ClippableStandardMaterial>()
            .init_asset::<PbrExtendedMaterial>()
            .init_asset::<crate::env::LocalizedCloudMaterial>();
        app.init_resource::<BinaryAssetHub>()
            .init_resource::<NodeVisualRegistry>()
            .init_resource::<SceneRuntimeClock>()
            .init_resource::<Light3dRuntimeState>();
        app.add_systems(Update, sync_clipping_planes);

        let mk_box = |id: &str, x: f32| TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            highlight_on_pick: true,
            material_id: Some("mat-box".to_owned()),
            position: [x, 0.0, 0.0],
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
                subdivisions: 12,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };

        let twin_doc = TwinSceneDocument {
            materials: vec![TwinMaterialDef {
                id: "mat-box".to_owned(),
                name: "SharedMetal".to_owned(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig::default()),
                ..TwinMaterialDef::default()
            }],
            nodes: vec![
                mk_box("box-1", 0.0),
                mk_box("box-2", 4.0),
                mk_box("box-3", 8.0),
            ],
            ..TwinSceneDocument::default()
        };
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: digitaltwin_scene::ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-1".to_owned(),
                name: "Main".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let state = TwinSurfaceState::new(
            doc,
            rustc_hash::FxHashMap::default(),
            rustc_hash::FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();
        let st_ptr = &state as *const TwinSurfaceState as usize;
        let revs_ptr = &mut revisions as *mut SyncedRevisions as usize;
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<crate::env::LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    // SAFETY: synchronous single-threaded unit-test closure.
                    let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                    // SAFETY: synchronous single-threaded unit-test closure.
                    let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: st_ref,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: revs_mut,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: None,
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("sync_slot_3d_with_context");

        app.update();

        let (e1, e2, e3) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "box-1").and_then(|r| r.root_entity).expect("e1"),
                reg.get(0, "box-2").and_then(|r| r.root_entity).expect("e2"),
                reg.get(0, "box-3").and_then(|r| r.root_entity).expect("e3"),
            )
        };

        let m1_id = app.world().entity(e1).get::<Mesh3d>().expect("m1").0.id();
        let m2_id = app.world().entity(e2).get::<Mesh3d>().expect("m2").0.id();
        let m3_id = app.world().entity(e3).get::<Mesh3d>().expect("m3").0.id();
        assert!(matches!(m1_id, AssetId::Uuid { .. }));
        assert_eq!(m1_id, m2_id);
        assert_eq!(m2_id, m3_id);

        let mat1_id = app
            .world()
            .entity(e1)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("mat1")
            .0
            .id();
        let mat2_id = app
            .world()
            .entity(e2)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("mat2")
            .0
            .id();
        let mat3_id = app
            .world()
            .entity(e3)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("mat3")
            .0
            .id();
        assert_eq!(mat1_id, mat2_id);
        assert_eq!(mat2_id, mat3_id);
        let shared_mat_id = mat1_id;
        assert!(
            !app.world()
                .entity(e1)
                .get::<SharedPbrExtBatch>()
                .expect("b1")
                .isolated
        );

        let mut cursor = app
            .world()
            .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>()
            .get_cursor();
        // Advance cursor past initial Creation/Modified events from frame 1.
        let _ = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>(),
            )
            .count();

        app.update();
        let idle_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<PbrExtendedMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { .. }));
        assert!(
            !idle_modified,
            "idle frame on shared PbrExtendedMaterial must not emit AssetEvent::Modified"
        );

        // Highlight box-1 -> COW isolate only box-1.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &["box-1".to_owned()], None, false);
        app.update();

        let b1_hl = app
            .world()
            .entity(e1)
            .get::<SharedPbrExtBatch>()
            .expect("b1_hl");
        assert!(b1_hl.isolated);
        let hl_mat_id = app
            .world()
            .entity(e1)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("hl_mat")
            .0
            .id();
        assert_ne!(hl_mat_id, shared_mat_id);
        assert_eq!(
            app.world()
                .entity(e2)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat2_still")
                .0
                .id(),
            shared_mat_id
        );
        assert!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(hl_mat_id)
                .expect("hl asset")
                .extension
                .uniforms
                .ao_bake_params
                .x
                > 0.0
        );

        // Clear highlight -> re-batch box-1 back onto canonical handle.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        assert!(
            !app.world()
                .entity(e1)
                .get::<SharedPbrExtBatch>()
                .expect("b1_rebatched")
                .isolated
        );
        assert_eq!(
            app.world()
                .entity(e1)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat1_rebatched")
                .0
                .id(),
            shared_mat_id
        );

        // Clipping on box-2 -> COW isolate only box-2, then despawn cutter -> re-batch.
        app.world_mut().entity_mut(e2).insert(ClipLeafTarget {
            slot: 0,
            node_id: "box-2".to_owned(),
        });
        let cutter = app
            .world_mut()
            .spawn((
                ClipPlaneCutter {
                    slot: 0,
                    target_node_id: "box-2".to_owned(),
                    local_normal: Vec3::Y,
                    local_offset: 0.0,
                },
                Transform::IDENTITY,
                GlobalTransform::IDENTITY,
            ))
            .id();
        app.update();

        let b2_clip = app
            .world()
            .entity(e2)
            .get::<SharedPbrExtBatch>()
            .expect("b2_clip");
        assert!(b2_clip.isolated);
        let clip_mat_id = app
            .world()
            .entity(e2)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("clip_mat")
            .0
            .id();
        assert_ne!(clip_mat_id, shared_mat_id);
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(clip_mat_id)
                .expect("clip asset")
                .extension
                .uniforms
                .clip_and_vf_meta
                .x,
            1.0
        );
        assert_eq!(
            app.world()
                .entity(e3)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat3_untouched")
                .0
                .id(),
            shared_mat_id
        );

        app.world_mut().entity_mut(cutter).despawn();
        app.update();
        assert!(
            !app.world()
                .entity(e2)
                .get::<SharedPbrExtBatch>()
                .expect("b2_rebatched")
                .isolated
        );
        assert_eq!(
            app.world()
                .entity(e2)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat2_rebatched")
                .0
                .id(),
            shared_mat_id
        );

        // Despawning all entities in a shared batch must prune the canonical pool entry via RemovedComponents.
        assert_eq!(app.world().resource::<SharedPbrExtPool>().entries.len(), 1);
        app.world_mut().entity_mut(e1).despawn();
        app.world_mut().entity_mut(e2).despawn();
        app.world_mut().entity_mut(e3).despawn();
        app.update();
        assert!(
            app.world()
                .resource::<SharedPbrExtPool>()
                .entries
                .is_empty(),
            "SharedPbrExtPool must prune unused entries once all SharedPbrExtBatch entities despawn"
        );
    }

    #[test]
    fn sync_pbr_ext_runtime_handles_unbatched_deselect_and_static_rim_without_slot_interaction() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<NodeVisualRegistry>()
            .add_plugins(MaterialsPlugin);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();

        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mut ext_with_static_rim = PbrSurfaceExtension::default();
        ext_with_static_rim.uniforms.ao_bake_params.x = 1.0;

        // Spawn an unbatched `Map3dRegionVisualPart`-like entity without `SharedPbrExtBatch`.
        let mut unbatched_mat = PbrExtendedMaterial {
            base: StandardMaterial::default(),
            extension: ext_with_static_rim.clone(),
        };
        unbatched_mat.extension.uniforms.ao_bake_params.x = 0.75;
        let unbatched_h = app
            .world_mut()
            .resource_mut::<Assets<PbrExtendedMaterial>>()
            .add(unbatched_mat);
        let unbatched_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "region-1".to_owned(),
                    is_root: true,
                },
                MeshMaterial3d(unbatched_h.clone()),
                Transform::IDENTITY,
                GlobalTransform::IDENTITY,
            ))
            .id();

        let pending_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "static-sel".to_owned(),
                    is_root: true,
                },
                MeshMaterial3d(std_mat),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "static-sel".to_owned(),
                    extension: ext_with_static_rim,
                    lightmap: None,
                },
                Transform::IDENTITY,
                GlobalTransform::IDENTITY,
            ))
            .id();

        // Without any `slot_interaction` registered, static `sel_rim` is preserved.
        app.update();
        assert!(
            (app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(&unbatched_h)
                .expect("unbatched mat")
                .extension
                .uniforms
                .ao_bake_params
                .x
                - 0.75)
                .abs()
                < 1e-6
        );
        let pending_mat_id = app
            .world()
            .entity(pending_e)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("upgraded pending mat")
            .0
            .id();
        assert!(
            (app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(pending_mat_id)
                .expect("upgraded mat")
                .extension
                .uniforms
                .ao_bake_params
                .x
                - 1.0)
                .abs()
                < 1e-6
        );

        // Register highlight meta and an empty live interaction snapshot -> both must clear to 0.0.
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.set_highlight_meta(
                0,
                "region-1",
                crate::registry::NodeHighlightMeta {
                    editor_allow_highlight: true,
                    runtime_allow_highlight: true,
                    own_highlight_color: Vec4::new(0.0, 1.0, 1.0, 1.0),
                    ..Default::default()
                },
            );
            reg.set_slot_interaction(0, &[], None, false);
        }
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(&unbatched_h)
                .expect("unbatched cleared")
                .extension
                .uniforms
                .ao_bake_params
                .x,
            0.0
        );
        assert!(
            !app.world()
                .entity(pending_e)
                .get::<SharedPbrExtBatch>()
                .expect("pending batch")
                .isolated,
            "clearing selection must re-batch previously isolated entity"
        );

        // Selecting region-1 activates highlight, and clearing reverts to 0.0 cleanly.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &["region-1".to_owned()], None, false);
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(&unbatched_h)
                .expect("unbatched selected")
                .extension
                .uniforms
                .ao_bake_params
                .x,
            1.0
        );
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(&unbatched_h)
                .expect("unbatched selected color")
                .extension
                .uniforms
                .highlight_color,
            Vec4::new(0.0, 1.0, 1.0, 1.0)
        );

        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(&unbatched_h)
                .expect("unbatched deselected")
                .extension
                .uniforms
                .ao_bake_params
                .x,
            0.0
        );
        let _ = unbatched_e;
    }

    #[test]
    fn sync_pbr_ext_runtime_coordinates_decal_highlight_rebatch_and_multi_slot_isolation() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), MaterialsPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<Image>()
            .init_asset::<PbrExtendedMaterial>();
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<NodeVisualRegistry>();

        let decal_url = "/kits/materials/textures/test_decal_hl.webp".to_owned();
        let tex_bytes = HashMap::from([(decal_url.clone(), (2_u32, 2_u32, vec![255_u8; 16]))]);
        app.world_mut()
            .resource_scope(|world, mut hub: Mut<BinaryAssetHub>| {
                let mut images = world.resource_mut::<Assets<Image>>();
                hub.ingest_pending_assets(&mut HashMap::new(), &tex_bytes, None, &mut images);
            });

        let mesh_h = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::new(1.0, 1.0, 1.0)));
        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());

        let mut ext_decal = PbrSurfaceExtension::default();
        ext_decal.uniforms.decal_meta.x = 1.0;

        // Slot 0: two shared-batch entities sharing identical base/ext.
        let s0_a = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "s0-a".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h.clone()),
                MeshMaterial3d(std_mat.clone()),
                Transform::from_xyz(0.0, 0.0, 0.0),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "s0-a".into(),
                    extension: ext_decal.clone(),
                    lightmap: None,
                },
            ))
            .id();
        let s0_b = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "s0-b".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h.clone()),
                MeshMaterial3d(std_mat.clone()),
                Transform::from_xyz(50.0, 0.0, 0.0),
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "s0-b".into(),
                    extension: ext_decal.clone(),
                    lightmap: None,
                },
            ))
            .id();

        // Slot 1: two shared-batch entities on an independent slot.
        let s1_a = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 1,
                    layer_id: "s1-a".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h.clone()),
                MeshMaterial3d(std_mat.clone()),
                Transform::IDENTITY,
                PendingPbrExtUpgrade {
                    slot: 1,
                    node_id: "s1-a".into(),
                    extension: ext_decal.clone(),
                    lightmap: None,
                },
            ))
            .id();
        let s1_b = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 1,
                    layer_id: "s1-b".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h),
                MeshMaterial3d(std_mat),
                Transform::IDENTITY,
                PendingPbrExtUpgrade {
                    slot: 1,
                    node_id: "s1-b".into(),
                    extension: ext_decal,
                    lightmap: None,
                },
            ))
            .id();

        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            for (slot, id, col) in [
                (0, "s0-a", Vec4::new(0.1, 0.9, 1.0, 1.0)),
                (0, "s0-b", Vec4::new(0.1, 0.9, 1.0, 1.0)),
                (1, "s1-a", Vec4::new(1.0, 0.4, 0.2, 1.0)),
                (1, "s1-b", Vec4::new(1.0, 0.4, 0.2, 1.0)),
            ] {
                reg.set_highlight_meta(
                    slot,
                    id,
                    crate::registry::NodeHighlightMeta {
                        editor_allow_highlight: true,
                        runtime_allow_highlight: true,
                        own_highlight_color: col,
                        ..Default::default()
                    },
                );
            }
            reg.set_slot_interaction(0, &[], None, false);
            reg.set_slot_interaction(1, &[], None, false);
        }

        // Initial idle upgrade: both pairs share canonical pool handles cleanly.
        app.update();
        assert!(
            !app.world()
                .entity(s0_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        assert!(
            !app.world()
                .entity(s0_b)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        assert!(
            !app.world()
                .entity(s1_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        assert!(
            !app.world()
                .entity(s1_b)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );

        // Spawn decal targeting only `s0-a`: `s0-a` COW-isolates with decal, `s0-b` stays batched.
        let box_size = Vec3::new(8.0, 4.0, 8.0);
        let world_m = Mat4::from_scale(box_size);
        let decal_e = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "decal-s0-a".into(),
                    is_root: true,
                },
                DecalProjectorVolume {
                    slot: 0,
                    node_id: "decal-s0-a".into(),
                    target_mesh_id: Some("s0-a".into()),
                    texture_url: decal_url,
                    opacity: 0.85,
                    box_size,
                    fallback_box_from_world: world_m.inverse(),
                    fallback_center: Vec3::ZERO,
                    bounding_radius: 8.0,
                },
                Transform::IDENTITY,
                Visibility::Inherited,
            ))
            .id();

        app.update();
        assert!(
            app.world()
                .entity(s0_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        assert!(
            !app.world()
                .entity(s0_b)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        {
            let mat_id = app
                .world()
                .entity(s0_a)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat")
                .0
                .id();
            let mat = app
                .world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(mat_id)
                .expect("ext");
            assert!(mat.extension.uniforms.decal_meta.z > 0.5);
            assert!(mat.extension.decal_texture.is_some());
            assert_eq!(mat.extension.uniforms.ao_bake_params.x, 0.0);
        }

        // Select `s0-a` AND `s1-a` simultaneously: both gain highlight; `s0-a` retains decal.
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.set_slot_interaction(0, &["s0-a".into()], None, false);
            reg.set_slot_interaction(1, &["s1-a".into()], None, false);
        }
        app.update();
        assert!(
            app.world()
                .entity(s1_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        assert!(
            !app.world()
                .entity(s1_b)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated
        );
        {
            let mat_id = app
                .world()
                .entity(s0_a)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat")
                .0
                .id();
            let mat = app
                .world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(mat_id)
                .expect("ext");
            assert!(mat.extension.uniforms.decal_meta.z > 0.5);
            assert!((mat.extension.uniforms.ao_bake_params.x - 1.0).abs() < 1e-6);
            assert_eq!(
                mat.extension.uniforms.highlight_color,
                Vec4::new(0.1, 0.9, 1.0, 1.0)
            );
        }

        // Deselect `s0-a` while decal remains active -> rim clears to 0.0, stays isolated with decal.
        // Simultaneously keep `s1-a` selected (`any_highlight_active` still true!) and verify
        // `s0-b` stays batched.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        assert!(
            app.world()
                .entity(s0_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated,
            "s0-a must remain isolated while decal is still active"
        );
        {
            let mat_id = app
                .world()
                .entity(s0_a)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat")
                .0
                .id();
            let mat = app
                .world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(mat_id)
                .expect("ext");
            assert!(mat.extension.uniforms.decal_meta.z > 0.5);
            assert_eq!(mat.extension.uniforms.ao_bake_params.x, 0.0);
        }

        // Re-select `s0-a`, then hide decal while still selected -> decal clears, stays isolated
        // because highlight is still active. Meanwhile clear slot 1 selection while slot 0 stays
        // active -> `s1-a` must clear rim and re-batch even while `any_highlight_active == true`.
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.set_slot_interaction(0, &["s0-a".into()], None, false);
            reg.set_slot_interaction(1, &[], None, false);
        }
        *app.world_mut()
            .entity_mut(decal_e)
            .get_mut::<Visibility>()
            .expect("vis") = Visibility::Hidden;
        app.update();
        assert!(
            !app.world()
                .entity(s1_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated,
            "slot 1 deselected entity must re-batch even while slot 0 still has an active selection"
        );
        assert!(
            app.world()
                .entity(s0_a)
                .get::<SharedPbrExtBatch>()
                .expect("b")
                .isolated,
            "s0-a must remain isolated after decal hides while highlight is still active"
        );
        {
            let mat_id = app
                .world()
                .entity(s0_a)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat")
                .0
                .id();
            let mat = app
                .world()
                .resource::<Assets<PbrExtendedMaterial>>()
                .get(mat_id)
                .expect("ext");
            assert!(mat.extension.uniforms.decal_meta.z <= 0.5);
            assert!(mat.extension.decal_texture.is_none());
            assert!((mat.extension.uniforms.ao_bake_params.x - 1.0).abs() < 1e-6);
        }

        // Finally clear slot 0 selection -> `s0-a` re-batches back to canonical pool handle.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        let s0_a_batch = app
            .world()
            .entity(s0_a)
            .get::<SharedPbrExtBatch>()
            .expect("b");
        assert!(!s0_a_batch.isolated);
        assert_eq!(
            app.world()
                .entity(s0_a)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .expect("mat")
                .0
                .id(),
            s0_a_batch.shared_id
        );

        // Clearing slot 0 interaction on surface teardown leaves `has_any_active_highlight() == false`.
        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.set_slot_interaction(0, &["s0-a".into()], None, false);
            assert!(reg.has_any_active_highlight());
            reg.clear_slot_interaction(0);
            assert!(!reg.has_any_active_highlight());
        }
    }

    #[test]
    fn upgrade_pending_pbr_ext_materials_with_normal_map_does_not_panic_on_extracted_mesh() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), MaterialsPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<Image>()
            .init_asset::<StandardMaterial>()
            .init_asset::<PbrExtendedMaterial>();
        app.init_resource::<NodeVisualRegistry>();

        let mut mesh = Mesh::from(Cuboid::from_size(Vec3::ONE));
        mesh.asset_usage = bevy::asset::RenderAssetUsages::RENDER_WORLD;
        let _ = mesh.take_gpu_data().expect("take_gpu_data marks extracted");
        let mesh_h = app.world_mut().resource_mut::<Assets<Mesh>>().add(mesh);
        let dummy_norm_img = Image::default();
        let norm_h = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(dummy_norm_img);
        let std_mat = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                normal_map_texture: Some(norm_h),
                ..default()
            });

        let ent = app
            .world_mut()
            .spawn((
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "extracted-normal".into(),
                    is_root: true,
                },
                Mesh3d(mesh_h),
                MeshMaterial3d(std_mat),
                Transform::IDENTITY,
                PendingPbrExtUpgrade {
                    slot: 0,
                    node_id: "extracted-normal".into(),
                    extension: PbrSurfaceExtension::default(),
                    lightmap: None,
                },
            ))
            .id();

        app.update();

        assert!(
            app.world()
                .entity(ent)
                .get::<MeshMaterial3d<PbrExtendedMaterial>>()
                .is_some(),
            "normal-mapped extracted RENDER_WORLD mesh must upgrade without panicking"
        );
    }

    #[test]
    fn resolve_vf_projections_stack_arrays_handle_zero_one_partial_and_overflow_projectors() {
        use crate::plotting::video_fusion::VideoFusionProjector;
        use bevy::asset::RenderAssetUsages;
        use bevy::render::render_resource::{Extent3d, TextureDimension, TextureFormat};
        use digitaltwin_scene::TwinVideoFusionKind;

        let make_proj = |id: &str, alpha: f32, url: &str| VideoFusionProjector {
            slot: 0,
            node_id: id.to_owned(),
            kind: TwinVideoFusionKind::Projection,
            target_node_ids: vec!["recv-1".to_owned()],
            active_receiver_ids: vec!["recv-1".to_owned()],
            fov: 60.0,
            size: [10.0, 10.0],
            near: 0.5,
            far: 100.0,
            depth_bias: 0.002,
            video_url: url.to_owned(),
            protocol_type: None,
            rtsp_transport: None,
            allow_h265: false,
            alpha,
            alpha_map_url: None,
            camera_pose: None,
            world_position: [0.0, 10.0, 10.0],
            material: Handle::default(),
        };

        // 0 projectors -> None
        let mut vf_reg = VideoFusionRegistry::default();
        assert!(resolve_vf_projections(&mut vf_reg, None, None, 0, "recv-1", [0.0; 3]).is_none());

        // 1 projector without loaded texture -> count = 1, zero-area UV rects, texture = None
        vf_reg
            .projectors
            .insert((0, "proj-c".to_owned()), make_proj("proj-c", 0.75, ""));
        let hit1 = resolve_vf_projections(&mut vf_reg, None, None, 0, "recv-1", [0.0; 3])
            .expect("single projector hit");
        assert_eq!(hit1.count, 1);
        assert!(hit1.texture.is_none());
        assert_eq!(hit1.uv_rects[0], Vec4::ZERO);
        assert!((hit1.alphas[0] - 0.75).abs() < 1e-6);

        // 6 out-of-order projectors (> MAX_SIMULTANEOUS_VF_PROJECTORS = 4) with ONLY the 3rd
        // sorted projector ("proj-c") having a loaded texture (slot 0 = None, slot 2 = Some).
        let mut images = Assets::<Image>::default();
        let mut hub = BinaryAssetHub::default();
        let rgba_2x2 = vec![255_u8; 2 * 2 * 4];
        let mut pending_bin = HashMap::new();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("vid-c".to_owned(), (2_u32, 2_u32, rgba_2x2));
        hub.ingest_pending_assets(&mut pending_bin, &pending_rgba, None, &mut images);

        vf_reg.projectors.clear();
        for (id, alpha, url) in [
            ("proj-f", 0.60, ""),
            ("proj-b", 0.20, ""),
            ("proj-e", 0.50, ""),
            ("proj-c", 0.30, "vid-c"),
            ("proj-a", 0.10, ""),
            ("proj-d", 0.40, ""),
        ] {
            vf_reg
                .projectors
                .insert((0, id.to_owned()), make_proj(id, alpha, url));
        }

        // Fallback path (images = None): must pick lexicographically first 4 (a, b, c, d),
        // bind slot 2's texture ("proj-c"), and enable ONLY uv_rects[2].
        let fallback = resolve_vf_projections(&mut vf_reg, Some(&hub), None, 0, "recv-1", [0.0; 3])
            .expect("fallback multi-projector hit");
        assert_eq!(fallback.count, MAX_SIMULTANEOUS_VF_PROJECTORS);
        assert!((fallback.alphas[0] - 0.10).abs() < 1e-6);
        assert!((fallback.alphas[1] - 0.20).abs() < 1e-6);
        assert!((fallback.alphas[2] - 0.30).abs() < 1e-6);
        assert!((fallback.alphas[3] - 0.40).abs() < 1e-6);
        assert!(fallback.texture.is_some());
        assert_eq!(fallback.uv_rects[0], Vec4::ZERO);
        assert_eq!(fallback.uv_rects[1], Vec4::ZERO);
        assert_eq!(fallback.uv_rects[2], Vec4::new(0.0, 0.0, 1.0, 1.0));
        assert_eq!(fallback.uv_rects[3], Vec4::ZERO);

        // Atlas-packing path (images = Some): must pack a 2x2 atlas with only quadrant 2 populated
        // (and cache-hit on repeat call with the exact sorted key "proj-a|proj-b|proj-c|proj-d").
        let atlas_hit = resolve_vf_projections(
            &mut vf_reg,
            Some(&hub),
            Some(&mut images),
            0,
            "recv-1",
            [0.0; 3],
        )
        .expect("atlas multi-projector hit");
        assert_eq!(atlas_hit.count, MAX_SIMULTANEOUS_VF_PROJECTORS);
        let atlas_handle = atlas_hit.texture.as_ref().expect("atlas handle");
        let atlas_img = images.get(atlas_handle).expect("atlas image");
        let atlas_data = atlas_img.data.as_deref().expect("atlas pixels");
        // Quadrant 0 (top-left) is transparent; quadrant 2 (bottom-left, row 256) is opaque white.
        assert_eq!(&atlas_data[0..4], &[0, 0, 0, 0]);
        let q2_off = (256 * 512) * 4;
        assert_eq!(&atlas_data[q2_off..q2_off + 4], &[255, 255, 255, 255]);
        assert!(
            vf_reg
                .atlas_textures
                .contains_key(&(0, "proj-a|proj-b|proj-c|proj-d".to_owned()))
        );
        // Repeat call must hit the cached atlas at the same revision.
        let atlas_hit_2 = resolve_vf_projections(
            &mut vf_reg,
            Some(&hub),
            Some(&mut images),
            0,
            "recv-1",
            [0.0; 3],
        )
        .expect("cached atlas hit");
        assert_eq!(atlas_hit_2.revision, atlas_hit.revision);
        assert_eq!(
            atlas_hit_2.texture.as_ref().map(Handle::id),
            Some(atlas_handle.id())
        );

        // Ensure another slot (slot 1) is completely isolated.
        let _dummy = Image::new(
            Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            vec![0; 4],
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::RENDER_WORLD,
        );
        assert!(
            resolve_vf_projections(
                &mut vf_reg,
                Some(&hub),
                Some(&mut images),
                1,
                "recv-1",
                [0.0; 3],
            )
            .is_none()
        );
    }
}
