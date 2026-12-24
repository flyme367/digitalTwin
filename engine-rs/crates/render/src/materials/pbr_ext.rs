//! 10-Section PBR `ExtendedMaterial` (`PbrSurfaceExtension`), `Lightmap`, and environmental receivers (`F13.1`, `F13.3`).

use bevy::{
    asset::uuid_handle,
    core_pipeline::core_3d::{Transparent3d, TransparentSortingInfo3d},
    math::Affine2,
    mesh::{MeshVertexBufferLayoutRef, UvChannel},
    pbr::{
        ExtendedMaterial, Lightmap, MaterialExtension, MaterialExtensionKey,
        MaterialExtensionPipeline, PreparedMaterial, RenderMaterialInstances, StandardMaterial,
    },
    platform::collections::HashMap,
    prelude::*,
    render::{
        RenderApp,
        erased_render_asset::ErasedRenderAssets,
        extract_component::ExtractComponent,
        render_phase::ViewSortedRenderPhases,
        render_resource::{
            AsBindGroup, Face, RenderPipelineDescriptor, ShaderType, SpecializedMeshPipelineError,
        },
        sync_component::SyncComponent,
        sync_world::MainEntity,
        view::RetainedViewEntity,
    },
    shader::ShaderRef,
};
use digitaltwin_scene::{
    TwinAlphaBlendMode, TwinMaterialDef, TwinNodePayload, TwinPbrMaterialConfig,
    TwinPrimitiveShape, TwinPropValue, TwinSceneNode, TwinTransparencyMode,
};

use crate::{
    asset_hub::{BUILTIN_GROUND_GRID_ALIAS, BUILTIN_GROUND_GRID_URI, BinaryAssetHub},
    env::SlotSurfaceModifiers,
    materials::ao_region::{AoRegionRegistry, AoRegionVolume, MAX_AO_REGIONS},
    postfx::parse_hex_color,
    scene3d::{
        apply_weather_to_surface, default_node_base_color, legacy_prefab_preset,
        legacy_prefab_surface,
    },
};

/// Internal WESL shader handle for [`PbrSurfaceExtension`].
pub const PBR_EXT_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("7c2b91a4-3e58-4f10-9a7d-11e4a0c3b201");
/// Internal WESL prepass shader handle for [`PbrSurfaceExtension`] clipping discard.
pub const PBR_EXT_PREPASS_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("7c2b91a4-3e58-4f10-9a7d-11e4a0c3b202");

/// Pipeline specialization key for [`PbrSurfaceExtension`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub struct PbrExtKey {
    /// Explicit depth-write override (`Some(false)` for transparent overlays/glass).
    pub depth_write_override: Option<bool>,
    /// Non-zero hardware depth bias constant when `0 < |depth_offset| < 1`
    /// (since Bevy's `StandardMaterial` truncates `depth_bias as i32` to `0`).
    pub fractional_depth_bias: i8,
}

/// Strictly 16-byte `Vec4`-aligned GPU uniform buffer for [`PbrSurfaceExtension`] (WebGPU + WebGL2 safe).
#[derive(ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct PbrExtUniform {
    /// `(albedo_strength, normal_strength, normal_space_is_object, albedo_alpha_channel)`.
    pub params0: Vec4,
    /// `(receive_snow, receive_water, receive_ao_region, receive_video_fusion)`.
    pub params1: Vec4,
    /// `(wetness, snow_cover, has_alpha_tex, has_lightmap_tex)`.
    pub weather_params: Vec4,
    /// `(sss_r, sss_g, sss_b, sss_enabled)`.
    pub sss_and_flags: Vec4,
    /// `(ao_region_count, lightmap_active, disable_lighting, effective_alpha)`.
    pub ao_meta: Vec4,
    /// Packed `AoRegion` world centers and falloff radii (`xyz = center, w = radius`).
    pub ao_centers_radius: [Vec4; MAX_AO_REGIONS],
    /// Packed `AoRegion` half-extents and intensities (`xyz = half_extents, w = intensity`).
    pub ao_extents_intensity: [Vec4; MAX_AO_REGIONS],
    /// World-space clipping planes `(nx, ny, nz, d)` (`dot(pos, n) + d < 0` discards).
    pub clip_planes: [Vec4; 4],
    /// `(clip_plane_count, vf_active, vf_alpha, vf_depth_bias)`.
    pub clip_and_vf_meta: Vec4,
    /// Active VideoFusion projector `view_proj` matrix.
    pub vf_view_proj: Mat4,
    /// `(selection_rim, bake_active, bake_y_min, bake_y_max)`.
    pub ao_bake_params: Vec4,
    /// `(min_x, min_z, size_x, size_z)` baked heightfield XZ world bounds.
    pub ao_bake_bounds: Vec4,
    /// `(highlight_r, highlight_g, highlight_b, has_custom_highlight)` linear selection rim color.
    pub highlight_color: Vec4,
    /// `(sweep_enabled, sweep_speed, sweep_height_span, time_sec)` City Builder white-box tech sweep.
    pub tech_sweep_params: Vec4,
    /// `(sweep_r, sweep_g, sweep_b, vertical_grad_strength)` white-box scanline linear RGB & gradient.
    pub tech_sweep_color: Vec4,
    /// `(uv_speed_u, uv_speed_v, alpha_uv_scale_u, alpha_uv_scale_v)` UV scroll & optional separate opacity UV scale.
    pub uv_scroll_params: Vec4,
    /// `(normal_uv_scale_u, normal_uv_scale_v, hud_spin_rad_per_sec, elapsed_sec)` separate normal tiling & GPU concentric HUD spin.
    pub extra_uv_and_spin: Vec4,
    /// `(receive_decals [0/1], decal_opacity [0..1], decal_active [0/1], lightmap_level [0..8])`.
    pub decal_meta: Vec4,
    /// World-to-normalized-decal-box transform mapping `world_pos -> [-0.5..0.5]^3`.
    pub decal_world_to_local: Mat4,
    /// `(enabled [0/1], density_u, density_v, line_width)` holographic latitude/longitude wireframe grid.
    pub holo_grid_params: Vec4,
    /// `(r, g, b, fresnel_power)` linear holographic grid & Fresnel rim emissive color.
    pub holo_fresnel_color: Vec4,
    /// `(enabled [0/1], level_0_1 [0..1], y_min, y_max)` world-space holographic liquid-level fill.
    pub holo_liquid_params: Vec4,
    /// `(r, g, b, time_sec)` linear liquid-level/meniscus emissive color & animation clock.
    pub holo_liquid_color: Vec4,
    /// Extra VideoFusion projector `view_proj` matrices (projectors 1..=3, up to 4 simultaneous projectors).
    pub vf_extra_view_projs: [Mat4; 3],
    /// Extra VideoFusion projector metadata `(vf_active, vf_alpha, vf_depth_bias, 0.0)` for slots 1..=3.
    pub vf_extra_metas: [Vec4; 3],
    /// UV atlas sub-rectangles `(u_min, v_min, u_scale, v_scale)` for VideoFusion projectors 0..=3.
    pub vf_uv_rects: [Vec4; 4],
    /// `(sun_dir_x, sun_dir_y, sun_dir_z, sss_strength)` for view/light-dependent PBR subsurface scattering.
    pub sss_sun_dir: Vec4,
    /// `(motion_blur_per_object [0/1], 0.0, 0.0, 0.0)` per-slot motion vector prepass control (`DEF-TWIN-23`).
    pub motion_and_extra: Vec4,
}

impl Default for PbrExtUniform {
    fn default() -> Self {
        Self {
            params0: Vec4::new(1.0, 1.0, 0.0, 0.0),
            params1: Vec4::ONE,
            weather_params: Vec4::ZERO,
            sss_and_flags: Vec4::ZERO,
            ao_meta: Vec4::new(0.0, 0.0, 0.0, 1.0),
            ao_centers_radius: [Vec4::ZERO; MAX_AO_REGIONS],
            ao_extents_intensity: [Vec4::ZERO; MAX_AO_REGIONS],
            clip_planes: [Vec4::ZERO; 4],
            clip_and_vf_meta: Vec4::ZERO,
            vf_view_proj: Mat4::IDENTITY,
            ao_bake_params: Vec4::ZERO,
            ao_bake_bounds: Vec4::ZERO,
            highlight_color: Vec4::ZERO,
            tech_sweep_params: Vec4::ZERO,
            tech_sweep_color: Vec4::new(0.14, 0.78, 1.0, 0.55),
            uv_scroll_params: Vec4::ZERO,
            extra_uv_and_spin: Vec4::ZERO,
            decal_meta: Vec4::new(1.0, 0.0, 0.0, 1.0),
            decal_world_to_local: Mat4::IDENTITY,
            holo_grid_params: Vec4::ZERO,
            holo_fresnel_color: Vec4::new(0.0, 0.0, 0.0, 2.2),
            holo_liquid_params: Vec4::ZERO,
            holo_liquid_color: Vec4::ZERO,
            vf_extra_view_projs: [Mat4::IDENTITY; 3],
            vf_extra_metas: [Vec4::ZERO; 3],
            vf_uv_rects: [Vec4::new(0.0, 0.0, 1.0, 1.0); 4],
            sss_sun_dir: Vec4::new(0.4, 0.78, 0.48, 1.0),
            motion_and_extra: Vec4::new(1.0, 0.0, 0.0, 0.0),
        }
    }
}

/// Active 3D projected decal volume component attached to `kitPieceType == "decal"` entities.
#[derive(Component, Debug, Clone)]
pub struct DecalProjectorVolume {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Decal scene node ID.
    pub node_id: String,
    /// Optional target node ID when bound via `跟随物体` (`targetMeshId`).
    pub target_mesh_id: Option<String>,
    /// Albedo decal image key in [`BinaryAssetHub`].
    pub texture_url: String,
    /// Effective opacity in `[0, 1]`.
    pub opacity: f32,
    /// Unscaled local box dimensions `(width, projection_height, depth)` around origin.
    pub box_size: Vec3,
    /// Spawn-time world-to-normalized-box matrix (`[-0.5..0.5]^3`).
    pub fallback_box_from_world: Mat4,
    /// Spawn-time world center.
    pub fallback_center: Vec3,
    /// Approximate bounding sphere radius in world space.
    pub bounding_radius: f32,
}

/// Custom shader extension for Bevy [`StandardMaterial`] implementing all 10 Shanhaibi PBR sections.
#[derive(Asset, TypePath, AsBindGroup, Debug, Clone, Default)]
#[bind_group_data(PbrExtKey)]
pub struct PbrSurfaceExtension {
    /// 16-byte aligned PBR extension parameters and packed `AoRegion` array.
    #[uniform(100)]
    pub uniforms: PbrExtUniform,
    /// Optional separate opacity mask texture (`alpha_texture_url`).
    #[texture(101)]
    #[sampler(102)]
    pub alpha_texture: Option<Handle<Image>>,
    /// Optional fallback lightmap texture sampled even when mesh lacks `ATTRIBUTE_UV_1`.
    #[texture(103)]
    #[sampler(104)]
    pub lightmap_texture: Option<Handle<Image>>,
    /// Optional VideoFusion projected texture (`receive_video_fusion`).
    #[texture(105)]
    #[sampler(106)]
    pub vf_texture: Option<Handle<Image>>,
    /// Optional baked heightfield AO map (`Rgba8Unorm`, single active region per canvas slot).
    #[texture(107)]
    #[sampler(108)]
    pub ao_bake_texture: Option<Handle<Image>>,
    /// Optional projected 3D decal albedo texture (`receive_decals`).
    #[texture(109)]
    #[sampler(110)]
    pub decal_texture: Option<Handle<Image>>,
    /// Optional pipeline depth-write override (`false` disables depth write).
    pub depth_write_override: Option<bool>,
    /// Hardware depth bias fallback for fractional `depth_offset` in `(-1, 1) \ {0}`.
    pub fractional_depth_bias: i8,
}

impl From<&PbrSurfaceExtension> for PbrExtKey {
    fn from(ext: &PbrSurfaceExtension) -> Self {
        Self {
            depth_write_override: ext.depth_write_override,
            fractional_depth_bias: ext.fractional_depth_bias,
        }
    }
}

/// Extended PBR material combining Bevy [`StandardMaterial`] with [`PbrSurfaceExtension`].
pub type PbrExtendedMaterial = ExtendedMaterial<StandardMaterial, PbrSurfaceExtension>;

/// Tracks canonical batch ownership and Copy-On-Write isolation for [`PbrExtendedMaterial`].
#[derive(Component, Debug, Clone, Copy, PartialEq, Eq)]
pub struct SharedPbrExtBatch {
    pub slot: usize,
    pub batch_key: u64,
    pub shared_id: bevy::asset::AssetId<PbrExtendedMaterial>,
    pub isolated: bool,
}

impl MaterialExtension for PbrSurfaceExtension {
    fn fragment_shader() -> ShaderRef {
        PBR_EXT_SHADER_HANDLE.into()
    }

    fn deferred_fragment_shader() -> ShaderRef {
        PBR_EXT_SHADER_HANDLE.into()
    }

    fn prepass_fragment_shader() -> ShaderRef {
        PBR_EXT_PREPASS_SHADER_HANDLE.into()
    }

    fn specialize(
        _pipeline: &MaterialExtensionPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        _layout: &MeshVertexBufferLayoutRef,
        key: MaterialExtensionKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        if let Some(depth_stencil) = descriptor.depth_stencil.as_mut() {
            if let Some(depth_write) = key.bind_group_data.depth_write_override {
                depth_stencil.depth_write_enabled = Some(depth_write);
            }
            if depth_stencil.bias.constant == 0 && key.bind_group_data.fractional_depth_bias != 0 {
                depth_stencil.bias.constant = i32::from(key.bind_group_data.fractional_depth_bias);
            }
        }
        Ok(())
    }
}

/// Maps Shanhaibi UV set index (`0` or `1`) to Bevy [`UvChannel`].
#[must_use]
pub const fn map_uv_channel(uv_set: u8) -> UvChannel {
    if uv_set == 1 {
        UvChannel::Uv1
    } else {
        UvChannel::Uv0
    }
}

/// Maps Shanhaibi [`TwinTransparencyMode`] and [`TwinAlphaBlendMode`] to Bevy [`AlphaMode`]
/// using the default `0.5` alpha cutoff for [`TwinTransparencyMode::AlphaTest`].
#[must_use]
pub fn map_pbr_alpha_mode(
    transparency: TwinTransparencyMode,
    blend: TwinAlphaBlendMode,
    effective_alpha: f32,
) -> AlphaMode {
    map_pbr_alpha_mode_with_cutoff(transparency, blend, effective_alpha, 0.5)
}

/// Maps Shanhaibi [`TwinTransparencyMode`], [`TwinAlphaBlendMode`], and `alpha_cutoff` to Bevy [`AlphaMode`].
#[must_use]
pub fn map_pbr_alpha_mode_with_cutoff(
    transparency: TwinTransparencyMode,
    blend: TwinAlphaBlendMode,
    effective_alpha: f32,
    alpha_cutoff: f32,
) -> AlphaMode {
    match blend {
        TwinAlphaBlendMode::Add | TwinAlphaBlendMode::OneOne | TwinAlphaBlendMode::ScreenMode => {
            return AlphaMode::Add;
        }
        TwinAlphaBlendMode::Multiply => return AlphaMode::Multiply,
        TwinAlphaBlendMode::PreMultiplied => return AlphaMode::Premultiplied,
        TwinAlphaBlendMode::Disable => return AlphaMode::Opaque,
        _ => {}
    }
    match transparency {
        TwinTransparencyMode::Opaque => {
            if effective_alpha < 0.99 {
                AlphaMode::Blend
            } else {
                AlphaMode::Opaque
            }
        }
        TwinTransparencyMode::AlphaTest => {
            let cutoff = if alpha_cutoff.is_finite() {
                alpha_cutoff.clamp(0.0, 1.0)
            } else {
                0.5
            };
            AlphaMode::Mask(cutoff)
        }
        TwinTransparencyMode::AlphaBlend | TwinTransparencyMode::AlphaTestAndBlend => {
            AlphaMode::Blend
        }
    }
}

/// Per-step `TransparentSortingInfo3d::Sorted { depth_bias }` stride for [`AlphaIndexSortOrder`].
///
/// Large enough (`10_000.0` world units per `alphaIndex` step) to dominate normal scene view-space
/// depth differences without mutating `StandardMaterial::depth_bias` (`wgpu::DepthBiasState::constant`).
pub const ALPHA_INDEX_SORT_STRIDE: f32 = 10_000.0;

/// Maximum absolute magnitude of the computed `TransparentSortingInfo3d::Sorted { depth_bias }`.
const MAX_ALPHA_INDEX_SORT_BIAS: f32 = 100_000_000.0;

/// Main-world & extracted `RenderApp` component encoding a mesh's Shanhaibi `alphaIndex` draw priority.
///
/// Higher `AlphaIndexSortOrder` values sort later in Bevy's `Transparent3d` phase (drawing on top of
/// lower `AlphaIndexSortOrder` transparent meshes regardless of camera-distance separation).
#[derive(Component, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AlphaIndexSortOrder(pub i32);

impl SyncComponent<RenderApp> for AlphaIndexSortOrder {
    type Target = Self;
}

impl ExtractComponent<RenderApp> for AlphaIndexSortOrder {
    type QueryData = &'static Self;
    type QueryFilter = ();
    type Out = Self;

    fn extract_component(
        item: bevy::ecs::query::QueryItem<'_, '_, Self::QueryData>,
    ) -> Option<Self::Out> {
        Some(*item)
    }
}

/// Computes `TransparentSortingInfo3d::Sorted { depth_bias }` from `base_depth_bias` (`pbr.depth_offset`)
/// and `alpha_index`, clamped cleanly within finite `f32`.
#[must_use]
pub fn compute_alpha_index_sort_depth_bias(base_depth_bias: f32, alpha_index: i32) -> f32 {
    let base = if base_depth_bias.is_finite() {
        base_depth_bias.clamp(-1000.0, 1000.0)
    } else {
        0.0
    };
    let total = f64::from(base) + f64::from(alpha_index) * f64::from(ALPHA_INDEX_SORT_STRIDE);
    total.clamp(
        -f64::from(MAX_ALPHA_INDEX_SORT_BIAS),
        f64::from(MAX_ALPHA_INDEX_SORT_BIAS),
    ) as f32
}

/// `RenderApp` system (`RenderSystems::QueueSweep`) that applies [`AlphaIndexSortOrder`]
/// offsets to [`TransparentSortingInfo3d::Sorted`] items in [`ViewSortedRenderPhases<Transparent3d>`].
///
/// Runs strictly after `RenderSystems::QueueMeshes` and before `sort_phase_system::<Transparent3d>`
/// (`RenderSystems::PhaseSort`). Reads `MaterialProperties::depth_bias` when available so retained
/// `Transparent3d` items stay idempotent across frames without mutating `wgpu::DepthBiasState`.
pub fn apply_alpha_index_to_transparent_3d(
    transparent_phases: Option<ResMut<ViewSortedRenderPhases<Transparent3d>>>,
    sort_orders: Query<(&MainEntity, &AlphaIndexSortOrder)>,
    render_materials: Option<Res<ErasedRenderAssets<PreparedMaterial>>>,
    render_material_instances: Option<Res<RenderMaterialInstances>>,
    mut had_any_orders: Local<bool>,
    mut applied_fallback_offsets: Local<HashMap<(RetainedViewEntity, MainEntity), f32>>,
) {
    let Some(mut transparent_phases) = transparent_phases else {
        return;
    };
    if sort_orders.is_empty() && !*had_any_orders {
        return;
    }

    let orders: HashMap<MainEntity, i32> = sort_orders
        .iter()
        .map(|(main_entity, order)| (*main_entity, order.0))
        .collect();

    for (view_entity, phase) in transparent_phases.iter_mut() {
        for item in phase.items.values_mut() {
            let main_entity = item.entity.1;
            let TransparentSortingInfo3d::Sorted { depth_bias, .. } = &mut item.sorting_info else {
                continue;
            };

            let material_base_bias = render_material_instances
                .as_ref()
                .zip(render_materials.as_ref())
                .and_then(|(instances, materials)| {
                    instances
                        .instances
                        .get(&main_entity)
                        .and_then(|inst| materials.get(inst.asset_id))
                })
                .map(|prepared| prepared.properties.depth_bias);

            if let Some(base_bias) = material_base_bias {
                applied_fallback_offsets.remove(&(*view_entity, main_entity));
                *depth_bias = match orders.get(&main_entity) {
                    Some(&alpha_index) => {
                        compute_alpha_index_sort_depth_bias(base_bias, alpha_index)
                    }
                    None => base_bias,
                };
            } else if let Some(&alpha_index) = orders.get(&main_entity) {
                let prev = applied_fallback_offsets
                    .get(&(*view_entity, main_entity))
                    .copied()
                    .unwrap_or(0.0);
                let base_bias = *depth_bias - prev;
                let target_bias = compute_alpha_index_sort_depth_bias(base_bias, alpha_index);
                *depth_bias = target_bias;
                applied_fallback_offsets
                    .insert((*view_entity, main_entity), target_bias - base_bias);
            } else if let Some(prev) = applied_fallback_offsets.remove(&(*view_entity, main_entity))
            {
                *depth_bias -= prev;
            }
        }
    }

    *had_any_orders = !orders.is_empty();
    if orders.is_empty() {
        applied_fallback_offsets.clear();
    }
}

/// Applies `PrimitiveMeta.alpha_index` ordering to [`StandardMaterial::depth_bias`] for
/// alpha-blended materials. Prefer [`AlphaIndexSortOrder`] + [`apply_alpha_index_to_transparent_3d`]
/// so `Transparent3d` sorting does not mutate `wgpu::DepthBiasState::constant`.
#[must_use]
pub fn apply_alpha_index_depth_bias(
    base_bias: f32,
    alpha_mode: AlphaMode,
    alpha_index: i32,
) -> f32 {
    let base = if base_bias.is_finite() {
        base_bias.clamp(-1000.0, 1000.0)
    } else {
        0.0
    };
    if alpha_index == 0
        || !matches!(
            alpha_mode,
            AlphaMode::Blend | AlphaMode::Premultiplied | AlphaMode::Add | AlphaMode::Multiply
        )
    {
        return base;
    }
    (base + (alpha_index as f32)).clamp(-1000.0, 1000.0)
}

/// Resolved input context for building [`StandardMaterial`] and [`PbrExtendedMaterial`].
#[derive(Clone, Copy)]
pub struct PbrBuildOptions<'a> {
    /// Target scene node.
    pub node: &'a TwinSceneNode,
    /// Optional 10-section PBR config.
    pub pbr: Option<&'a TwinPbrMaterialConfig>,
    /// Active `AoRegion` volumes in the slot.
    pub ao_volumes: &'a [AoRegionVolume],
    /// True when `SceneRuntimeClock` is in night phase.
    pub is_night: bool,
    /// Active weather surface wetness/snow modifiers.
    pub weather_mods: SlotSurfaceModifiers,
    /// Whether the node is selected.
    pub selected: bool,
    /// Whether the node is hovered.
    pub hovered: bool,
    /// Whether daytime reflections are permitted on this node.
    pub allow_daytime_reflection: bool,
    /// Node-level puddle receiver flag (combined with `pbr.receive_water`).
    pub node_receive_water: bool,
    /// Node-level snow receiver flag (combined with `pbr.receive_snow`).
    pub node_receive_snow: bool,
    /// Node-level AO region receiver flag (combined with `pbr.receive_ao_region`).
    pub node_receive_ao_region: bool,
    /// Optional binary asset hub for resolving texture handles.
    pub binary_hub: Option<&'a BinaryAssetHub>,
}

/// Resolves `(clearcoat, clearcoat_perceptual_roughness)` for glossy dielectric, glass,
/// polished stone, and SSR-enabled surfaces on WebGPU & WebGL2.
#[must_use]
pub fn resolve_clearcoat_params(
    pbr: Option<&TwinPbrMaterialConfig>,
    roughness: f32,
    metallic: f32,
    ior: f32,
    reflective_surface: bool,
) -> (f32, f32) {
    if !reflective_surface {
        return (0.0, 0.5);
    }
    let Some(p) = pbr else {
        return (0.0, 0.5);
    };
    if p.ssr_enabled {
        let clearcoat = (0.65 + (1.0 - roughness) * 0.35).clamp(0.45, 1.0);
        let coat_roughness = (roughness * 0.35).clamp(0.04, 0.25);
        return (clearcoat, coat_roughness);
    }
    if roughness <= 0.25 && metallic < 0.55 && ior >= 1.45 {
        let ior_boost = ((ior - 1.45) / 0.55).clamp(0.0, 1.0) * 0.09;
        let clearcoat = (0.55 + (0.25 - roughness) * 1.8 + ior_boost).clamp(0.45, 1.0);
        let coat_roughness = (roughness * 0.35).clamp(0.04, 0.18);
        return (clearcoat, coat_roughness);
    }
    (0.0, 0.5)
}

/// Builds a full 10-section Bevy [`StandardMaterial`] for `StandardMaterial`-only callers.
#[must_use]
pub fn build_standard_material_from_pbr(opts: &PbrBuildOptions<'_>) -> StandardMaterial {
    build_standard_material_inner(opts, true)
}

fn mat_prop_bool(
    props: &std::collections::BTreeMap<String, TwinPropValue>,
    keys: &[&str],
) -> Option<bool> {
    for key in keys {
        if let Some(val) = props.get(*key) {
            match val {
                TwinPropValue::Bool(b) => return Some(*b),
                TwinPropValue::Int(i) => return Some(*i != 0),
                TwinPropValue::Str(s) => {
                    let norm = s.trim().to_ascii_lowercase();
                    if matches!(norm.as_str(), "true" | "1") {
                        return Some(true);
                    }
                    if matches!(norm.as_str(), "false" | "0") {
                        return Some(false);
                    }
                }
                _ => {}
            }
        }
    }
    None
}

fn mat_prop_f32(
    props: &std::collections::BTreeMap<String, TwinPropValue>,
    keys: &[&str],
) -> Option<f32> {
    for key in keys {
        if let Some(val) = props.get(*key) {
            let num = match val {
                TwinPropValue::Float(f) => Some(*f as f32),
                TwinPropValue::Int(i) => Some(*i as f32),
                TwinPropValue::Str(s) => s.trim().parse::<f32>().ok(),
                _ => None,
            };
            if let Some(v) = num
                && v.is_finite()
            {
                return Some(v);
            }
        }
    }
    None
}

/// Returns `true` when `TwinMaterialDef::extra_props` requests `wireframe` debug rendering.
#[must_use]
pub fn material_requests_wireframe(mat: &digitaltwin_scene::TwinMaterialDef) -> bool {
    mat_prop_bool(&mat.extra_props, &["wireframe"]).unwrap_or(false)
}

/// Returns whether a material's baked appearance changes at the day/night boundary.
pub(crate) fn material_requires_night_sync(material: &TwinMaterialDef) -> bool {
    material
        .pbr
        .as_ref()
        .is_some_and(|pbr| pbr.emissive_night_only || pbr.lightmap_night_only)
        || material_daytime_reflection_only(&material.extra_props)
}

fn material_daytime_reflection_only(
    extra_props: &std::collections::BTreeMap<String, TwinPropValue>,
) -> bool {
    mat_prop_bool(
        extra_props,
        &["reflection-at-daytime", "reflectionAtDaytime"],
    ) == Some(true)
}

/// Applies extended ShanHaiBi PBR parameters stored in `TwinMaterialDef::extra_props`
/// (`wireframe`, `specularIntensity`, `reflectionColor`, `reflection-at-daytime`,
/// `refractionEnabled`, `refractionIntensity`, `refraction-link-alpha`) onto `std_mat`.
pub fn apply_material_extra_props(
    std_mat: &mut StandardMaterial,
    extra_props: &std::collections::BTreeMap<String, TwinPropValue>,
    is_night: bool,
) {
    if extra_props.is_empty() {
        return;
    }
    if let Some(TwinPropValue::Str(hex)) = extra_props.get("reflectionColor")
        && let Some(tint) = parse_hex_color(hex)
    {
        std_mat.specular_tint = tint;
    }
    if let Some(spec) = mat_prop_f32(extra_props, &["specularIntensity", "specular-intensity"]) {
        let clamped = spec.clamp(0.0, 4.0);
        std_mat.reflectance = (std_mat.reflectance * clamped.sqrt()).clamp(0.0, 1.0);
    }
    if is_night && material_daytime_reflection_only(extra_props) {
        std_mat.reflectance = 0.0;
        std_mat.clearcoat = 0.0;
    }
    if let Some(ior) = mat_prop_f32(
        extra_props,
        &["ior", "indexOfRefraction", "index-of-refraction"],
    ) {
        std_mat.ior = ior.clamp(1.0, 3.0);
    }
    if mat_prop_bool(
        extra_props,
        &["refractionEnabled", "refraction", "refraction-enabled"],
    ) == Some(true)
    {
        let intensity = mat_prop_f32(
            extra_props,
            &["refractionIntensity", "refraction-intensity"],
        )
        .unwrap_or(0.3)
        .clamp(0.0, 1.0);
        std_mat.specular_transmission = intensity;
        std_mat.thickness = mat_prop_f32(
            extra_props,
            &[
                "refractionThickness",
                "refraction-thickness",
                "thickness",
                "ssr-depth",
            ],
        )
        .unwrap_or(0.5)
        .clamp(0.02, 5.0);
        if mat_prop_bool(
            extra_props,
            &["refraction-link-alpha", "refractionLinkAlpha"],
        ) == Some(true)
        {
            std_mat.alpha_mode = AlphaMode::Blend;
        }
    }
    if let Some(diff_trans) = mat_prop_f32(
        extra_props,
        &[
            "diffuseTransmission",
            "diffuse-transmission",
            "subsurfaceIntensity",
        ],
    ) {
        std_mat.diffuse_transmission = diff_trans.clamp(0.0, 1.0);
    }
    if mat_prop_bool(extra_props, &["wireframe"]) == Some(true) {
        std_mat.unlit = true;
    }
}

fn mat_prop_vec2(
    props: &std::collections::BTreeMap<String, TwinPropValue>,
    keys: &[&str],
) -> Option<Vec2> {
    for key in keys {
        if let Some(val) = props.get(*key) {
            match val {
                TwinPropValue::FloatList(v)
                    if v.len() >= 2 && v[0].is_finite() && v[1].is_finite() =>
                {
                    return Some(Vec2::new(v[0] as f32, v[1] as f32));
                }
                TwinPropValue::Vec3(v) if v[0].is_finite() && v[1].is_finite() => {
                    return Some(Vec2::new(v[0], v[1]));
                }
                TwinPropValue::Float(f) if f.is_finite() => {
                    return Some(Vec2::new(*f as f32, 0.0));
                }
                TwinPropValue::Str(s) => {
                    let nums: Vec<f32> = s
                        .split([',', ' '])
                        .filter_map(|p| p.trim().parse::<f32>().ok())
                        .filter(|v| v.is_finite())
                        .collect();
                    if let Some(&u) = nums.first() {
                        return Some(Vec2::new(u, nums.get(1).copied().unwrap_or(0.0)));
                    }
                }
                _ => {}
            }
        }
    }
    None
}

/// Applies extended white-box tech-sweep (`techSweep` / `whiteModelSweep`) and continuous UV
/// scroll (`uvSpeed`) from `TwinMaterialDef::extra_props` onto [`PbrSurfaceExtension`].
pub fn apply_material_ext_uniform_props(
    ext: &mut PbrSurfaceExtension,
    extra_props: &std::collections::BTreeMap<String, TwinPropValue>,
) {
    if extra_props.is_empty() {
        return;
    }
    if mat_prop_bool(
        extra_props,
        &[
            "techSweep",
            "tech-sweep",
            "whiteModelSweep",
            "scanLight",
            "scan-light",
        ],
    ) == Some(true)
    {
        let speed = mat_prop_f32(
            extra_props,
            &[
                "techSweepSpeed",
                "tech-sweep-speed",
                "scanSpeed",
                "scan-speed",
            ],
        )
        .unwrap_or(0.35)
        .clamp(0.02, 10.0);
        let span = mat_prop_f32(
            extra_props,
            &[
                "techSweepHeight",
                "tech-sweep-height",
                "scanHeight",
                "scan-height",
            ],
        )
        .unwrap_or(45.0)
        .clamp(1.0, 2_000.0);
        ext.uniforms.tech_sweep_params = Vec4::new(1.0, speed, span, 0.0);
        if let Some(hex) = [
            "techSweepColor",
            "tech-sweep-color",
            "scanColor",
            "scan-color",
        ]
        .into_iter()
        .find_map(|k| match extra_props.get(k) {
            Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.as_str()),
            _ => None,
        }) && let Some(c) = parse_hex_color(hex)
        {
            let lin = c.to_linear();
            let grad = mat_prop_f32(extra_props, &["techGradStrength", "gradStrength"])
                .unwrap_or(0.55)
                .clamp(0.0, 1.0);
            ext.uniforms.tech_sweep_color = Vec4::new(lin.red, lin.green, lin.blue, grad);
        }
    }
    if let Some(uv_spd) = mat_prop_vec2(
        extra_props,
        &["uvSpeed", "uv-speed", "albedoUvSpeed", "albedo-uv-speed"],
    ) {
        ext.uniforms.uv_scroll_params.x = uv_spd.x.clamp(-20.0, 20.0);
        ext.uniforms.uv_scroll_params.y = uv_spd.y.clamp(-20.0, 20.0);
    }
    if let Some(alpha_uv) = mat_prop_vec2(
        extra_props,
        &[
            "alphaUvScale",
            "alpha-uv-scale",
            "opacityUvScale",
            "opacity-texture-uvScale",
        ],
    ) {
        ext.uniforms.uv_scroll_params.z = alpha_uv.x.max(0.0);
        ext.uniforms.uv_scroll_params.w = alpha_uv.y.max(0.0);
    }
    if let Some(norm_uv) = mat_prop_vec2(
        extra_props,
        &[
            "normalUvScale",
            "normal-uv-scale",
            "bumpUvScale",
            "bump-texture-uvScale",
        ],
    ) {
        ext.uniforms.extra_uv_and_spin.x = norm_uv.x.max(0.0);
        ext.uniforms.extra_uv_and_spin.y = norm_uv.y.max(0.0);
    }
    if let Some(spin_deg) = mat_prop_f32(
        extra_props,
        &["hudSpinDegPerSec", "hud-spin-deg-per-sec", "hudRingSpinDeg"],
    ) {
        ext.uniforms.extra_uv_and_spin.z = spin_deg.clamp(-360.0, 360.0).to_radians();
    }
    if let Some(lm_level) = mat_prop_f32(
        extra_props,
        &[
            "lightmap-texture-level",
            "lightmapTextureLevel",
            "lightmap-level",
            "lightmapLevel",
        ],
    ) {
        ext.uniforms.decal_meta.w = lm_level.clamp(0.0, 8.0);
    }
    if mat_prop_bool(
        extra_props,
        &["holoGrid", "holo-grid", "hologramGrid", "hologram-grid"],
    ) == Some(true)
    {
        let (du, dv) = mat_prop_vec2(extra_props, &["holoGridDensity", "holo-grid-density"])
            .map_or_else(
                || {
                    let s = mat_prop_f32(extra_props, &["holoGridDensity", "holo-grid-density"])
                        .unwrap_or(18.0)
                        .clamp(1.0, 128.0);
                    (s, s)
                },
                |v| (v.x.clamp(1.0, 128.0), v.y.clamp(1.0, 128.0)),
            );
        let line_w = mat_prop_f32(extra_props, &["holoGridWidth", "holo-grid-width"])
            .unwrap_or(0.045)
            .clamp(0.004, 0.25);
        let fresnel_pow = mat_prop_f32(extra_props, &["holoFresnelPower", "holo-fresnel-power"])
            .unwrap_or(2.2)
            .clamp(0.3, 8.0);
        let strength = mat_prop_f32(
            extra_props,
            &["holoGridStrength", "holo-grid-strength", "holoStrength"],
        )
        .unwrap_or(1.8)
        .clamp(0.0, 12.0);
        let col = [
            "holoGridColor",
            "holo-grid-color",
            "holoColor",
            "holo-color",
        ]
        .into_iter()
        .find_map(|k| match extra_props.get(k) {
            Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => parse_hex_color(s),
            _ => None,
        })
        .unwrap_or(Color::srgb(0.24, 0.68, 1.0))
        .to_linear();
        ext.uniforms.holo_grid_params = Vec4::new(1.0, du, dv, line_w);
        ext.uniforms.holo_fresnel_color = Vec4::new(
            col.red * strength,
            col.green * strength,
            col.blue * strength,
            fresnel_pow,
        );
    }
    if let Some(level) = mat_prop_f32(extra_props, &["liquidLevel", "liquid-level"]) {
        let y_min = mat_prop_f32(extra_props, &["liquidYMin", "liquid-y-min"]).unwrap_or(0.0);
        let y_max =
            mat_prop_f32(extra_props, &["liquidYMax", "liquid-y-max"]).unwrap_or(y_min + 4.0);
        let strength = mat_prop_f32(extra_props, &["liquidStrength", "liquid-strength"])
            .unwrap_or(2.2)
            .clamp(0.0, 12.0);
        let col = ["liquidColor", "liquid-color"]
            .into_iter()
            .find_map(|k| match extra_props.get(k) {
                Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => parse_hex_color(s),
                _ => None,
            })
            .unwrap_or(Color::srgb(1.0, 0.56, 0.14))
            .to_linear();
        ext.uniforms.holo_liquid_params =
            Vec4::new(1.0, level.clamp(0.0, 1.0), y_min, y_max.max(y_min + 0.01));
        ext.uniforms.holo_liquid_color = Vec4::new(
            col.red * strength,
            col.green * strength,
            col.blue * strength,
            0.0,
        );
    }
    if let Some(TwinPropValue::Str(video_style)) = extra_props.get("albedo-video-style") {
        let mode = video_style.trim();
        if !mode.is_empty() && mode != "loop" {
            ext.uniforms.extra_uv_and_spin.z = 0.0;
        }
    }
    if ext.uniforms.weather_params.z.abs() > 1e-4 {
        let alpha_lvl = mat_prop_f32(
            extra_props,
            &["opacity-texture-level", "opacityTextureLevel"],
        )
        .unwrap_or(1.0)
        .clamp(0.001, 16.0);
        let from_rgb = mat_prop_bool(
            extra_props,
            &["opacity-getAlphaFromRGB", "opacityGetAlphaFromRgb"],
        )
        .unwrap_or(false);
        ext.uniforms.weather_params.z = if from_rgb { -alpha_lvl } else { alpha_lvl };
    }
    if let Some(sss_strength) = mat_prop_f32(
        extra_props,
        &[
            "subsurfaceIntensity",
            "subsurface-intensity",
            "sssIntensity",
            "sss-intensity",
            "translucencyIntensity",
            "translucency-intensity",
        ],
    ) {
        ext.uniforms.sss_sun_dir.w = sss_strength.clamp(0.1, 4.0);
    }
}

/// Scales unit UV tiling proportionally for large ground planes (`width >= 50` and `depth >= 50`)
/// so repeating PBR and water maps remain visible at world scale without breaking grid/pre-tiled UVs.
#[must_use]
pub(crate) fn scale_uv_for_large_plane(node: &TwinSceneNode, base_scale: [f32; 2]) -> [f32; 2] {
    let Some(TwinNodePayload::Primitive {
        shape: TwinPrimitiveShape::Plane,
        width,
        depth,
        ..
    }) = &node.payload
    else {
        return base_scale;
    };
    if !width.is_finite() || !depth.is_finite() || *width < 50.0 || *depth < 50.0 {
        return base_scale;
    }
    if base_scale[0].abs() > 16.0 || base_scale[1].abs() > 16.0 {
        return base_scale;
    }
    let sx = if node.scale[0].is_finite() && node.scale[0].abs() > 1e-4 {
        node.scale[0].abs()
    } else {
        1.0
    };
    let sz = if node.scale[2].is_finite() && node.scale[2].abs() > 1e-4 {
        node.scale[2].abs()
    } else {
        1.0
    };
    let tile_w = ((*width * sx) / 5.0).clamp(1.0, 256.0);
    let tile_d = ((*depth * sz) / 5.0).clamp(1.0, 256.0);
    [base_scale[0] * tile_w, base_scale[1] * tile_d]
}

fn build_standard_material_inner(
    opts: &PbrBuildOptions<'_>,
    bake_cpu_env_modifiers: bool,
) -> StandardMaterial {
    let pbr = opts.pbr;
    let default_color = default_node_base_color(opts.node);

    let raw_alpha = pbr.map_or(1.0, |p| p.alpha) * opts.node.opacity;
    let effective_alpha = if raw_alpha.is_finite() {
        raw_alpha.clamp(0.02, 1.0)
    } else {
        1.0
    };
    let albedo_strength = pbr.map_or(1.0, |p| {
        if p.albedo_strength.is_finite() {
            p.albedo_strength.clamp(0.0, 24.0)
        } else {
            1.0
        }
    });

    let extra_color = opts
        .node
        .extra_props
        .get("albedoColorOverride")
        .or_else(|| opts.node.extra_props.get("color"))
        .and_then(|val| match val {
            TwinPropValue::Str(hex) => parse_hex_color(hex),
            _ => None,
        });
    let mut base_color = extra_color
        .or_else(|| pbr.and_then(|p| parse_hex_color(&p.albedo_color)))
        .map(|c| c.with_alpha(effective_alpha))
        .unwrap_or(default_color);

    if bake_cpu_env_modifiers && (albedo_strength - 1.0).abs() > 1e-4 {
        let lin = base_color.to_linear();
        base_color = Color::LinearRgba(LinearRgba::new(
            (lin.red * albedo_strength).clamp(0.0, 24.0),
            (lin.green * albedo_strength).clamp(0.0, 24.0),
            (lin.blue * albedo_strength).clamp(0.0, 24.0),
            lin.alpha,
        ));
    }

    let suppress_day_refl = !opts.is_night && !opts.allow_daytime_reflection;
    let (default_metallic, default_roughness) =
        legacy_prefab_preset(opts.node).map_or((0.12, 0.52), legacy_prefab_surface);
    let mut metallic = pbr.map_or(default_metallic, |p| {
        if p.metallic.is_finite() {
            p.metallic.clamp(0.0, 1.0)
        } else {
            0.12
        }
    });
    let mut roughness = pbr.map_or(default_roughness, |p| {
        if p.roughness.is_finite() {
            p.roughness.clamp(0.04, 1.0)
        } else {
            0.52
        }
    });
    // Filament reflectance mapping: F0 = 0.16 * reflectance^2 => reflectance = sqrt(F0 / 0.16).
    let mut reflectance = pbr.map_or(0.5, |p| {
        if p.f0_coeff.is_finite() {
            (p.f0_coeff.max(0.0) / 0.16).sqrt().clamp(0.0, 1.0)
        } else {
            0.5
        }
    });
    if suppress_day_refl {
        metallic = 0.0;
        reflectance = 0.0;
        roughness = roughness.max(0.88);
    }

    let receive_water = opts.node_receive_water && pbr.is_none_or(|p| p.receive_water);
    let receive_snow = opts.node_receive_snow && pbr.is_none_or(|p| p.receive_snow);
    let receive_ao = opts.node_receive_ao_region && pbr.is_none_or(|p| p.receive_ao_region);

    let (final_color, final_roughness, final_reflectance) = if bake_cpu_env_modifiers {
        let (wc, wr, wrefl) = apply_weather_to_surface(
            base_color,
            roughness,
            reflectance,
            receive_water,
            receive_snow,
            opts.weather_mods,
        );
        let ao_factor = AoRegionRegistry::evaluate_volumes(
            opts.ao_volumes,
            Vec3::from_array(opts.node.position),
            receive_ao,
        );
        let srgba = wc.to_srgba();
        (
            Color::srgba(
                srgba.red * ao_factor,
                srgba.green * ao_factor,
                srgba.blue * ao_factor,
                srgba.alpha,
            ),
            wr,
            wrefl,
        )
    } else {
        (base_color, roughness, reflectance)
    };

    let pbr_emissive = if let Some(p) = pbr
        && p.emissive_intensity.is_finite()
        && p.emissive_intensity > 0.0
        && (!p.emissive_night_only || opts.is_night)
    {
        let mut col = parse_hex_color(&p.emissive_color)
            .unwrap_or(Color::BLACK)
            .to_linear();
        if col.red <= 1e-4
            && col.green <= 1e-4
            && col.blue <= 1e-4
            && p.emissive_texture_url
                .as_deref()
                .is_some_and(|u| !u.trim().is_empty())
        {
            col = LinearRgba::WHITE;
        }
        let gain = p.emissive_intensity.clamp(0.0, 16.0);
        LinearRgba::rgb(col.red * gain, col.green * gain, col.blue * gain)
    } else {
        LinearRgba::BLACK
    };

    // Selection & hover highlights are rendered via Shanhaibi-style golden Fresnel contour rim
    // (`ao_bake_params.x` in `pbr_ext.wgsl`) so the mesh keeps its true PBR albedo and textures.
    let emissive = pbr_emissive;

    let resolve_tex = |url: Option<&String>, linear: bool| -> Option<Handle<Image>> {
        let key = url?.trim();
        if key.is_empty() {
            return None;
        }
        opts.binary_hub?.resolve_image(key, linear)
    };

    let base_color_texture = resolve_tex(pbr.and_then(|p| p.albedo_texture_url.as_ref()), false);
    let emissive_texture = if pbr.is_some_and(|p| p.emissive_night_only && !opts.is_night) {
        None
    } else {
        resolve_tex(pbr.and_then(|p| p.emissive_texture_url.as_ref()), false)
    };
    let metallic_roughness_texture = resolve_tex(
        pbr.and_then(|p| p.roughness_metallic_texture_url.as_ref()),
        true,
    );
    let normal_map_texture = resolve_tex(pbr.and_then(|p| p.normal_texture_url.as_ref()), true);
    let occlusion_texture = resolve_tex(pbr.and_then(|p| p.ao_texture_url.as_ref()), true);

    let uv_transform = if let Some(p) = pbr {
        let raw_sx = if p.albedo_uv_scale[0].is_finite() && p.albedo_uv_scale[0].abs() > 1e-4 {
            p.albedo_uv_scale[0]
        } else {
            1.0
        };
        let raw_sy = if p.albedo_uv_scale[1].is_finite() && p.albedo_uv_scale[1].abs() > 1e-4 {
            p.albedo_uv_scale[1]
        } else {
            1.0
        };
        let is_builtin_ground_grid = p.albedo_texture_url.as_deref().is_some_and(|url| {
            let trimmed = url.trim();
            trimmed == BUILTIN_GROUND_GRID_URI || trimmed == BUILTIN_GROUND_GRID_ALIAS
        });
        let is_clamped_decal_plane = (p.albedo_alpha_channel
            && p.transparency_mode != TwinTransparencyMode::Opaque)
            || p.albedo_texture_url.as_deref().is_some_and(|url| {
                url.contains("/kits/whaletwin/assets/map-realistic-")
                    || url.contains("/kits/whaletwin/assets/map-tech-rings")
                    || url.contains("/kits/whaletwin/assets/map-tech-hud")
            })
            || mat_prop_bool(
                &opts.node.extra_props,
                &["lockUvScale", "uv-clamp", "singleUv"],
            ) == Some(true);
        let [sx, sy] = if is_builtin_ground_grid || is_clamped_decal_plane {
            [raw_sx, raw_sy]
        } else {
            scale_uv_for_large_plane(opts.node, [raw_sx, raw_sy])
        };
        let ox = if p.albedo_uv_offset[0].is_finite() {
            p.albedo_uv_offset[0]
        } else {
            0.0
        };
        let oy = if p.albedo_uv_offset[1].is_finite() {
            p.albedo_uv_offset[1]
        } else {
            0.0
        };
        Affine2::from_scale_angle_translation(Vec2::new(sx, sy), 0.0, Vec2::new(ox, oy))
    } else {
        Affine2::IDENTITY
    };

    let specular_tint = pbr
        .and_then(|p| parse_hex_color(&p.reflectivity_color))
        .unwrap_or(Color::WHITE);

    let ior = pbr.map_or(1.5, |p| {
        if p.ior.is_finite() {
            p.ior.clamp(1.0, 3.0)
        } else {
            1.5
        }
    });

    let backface_culling = pbr.is_none_or(|p| p.backface_culling);
    let two_sided_lighting = pbr.is_some_and(|p| p.two_sided_lighting);
    let double_sided = !backface_culling || two_sided_lighting;
    let cull_mode = if backface_culling {
        Some(Face::Back)
    } else {
        None
    };

    let alpha_mode = pbr.map_or_else(
        || {
            if final_color.alpha() < 0.99 {
                AlphaMode::Blend
            } else {
                AlphaMode::Opaque
            }
        },
        |p| {
            map_pbr_alpha_mode_with_cutoff(
                p.transparency_mode,
                p.alpha_mode,
                final_color.alpha(),
                p.alpha_cutoff,
            )
        },
    );

    let depth_bias = pbr.map_or(0.0, |p| {
        if p.depth_offset.is_finite() {
            p.depth_offset.clamp(-1000.0, 1000.0)
        } else {
            0.0
        }
    });

    let unlit = pbr.is_some_and(|p| p.unlit || !p.lit || p.disable_lighting);
    let (clearcoat, clearcoat_perceptual_roughness) =
        resolve_clearcoat_params(pbr, roughness, metallic, ior, !unlit && !suppress_day_refl);

    StandardMaterial {
        base_color: final_color,
        base_color_channel: pbr.map_or(UvChannel::Uv0, |p| map_uv_channel(p.albedo_uv_set)),
        base_color_texture,
        emissive,
        emissive_texture,
        perceptual_roughness: final_roughness,
        metallic,
        metallic_roughness_channel: pbr.map_or(UvChannel::Uv0, |p| {
            map_uv_channel(p.roughness_metallic_uv_set)
        }),
        metallic_roughness_texture,
        reflectance: final_reflectance,
        specular_tint,
        clearcoat,
        clearcoat_perceptual_roughness,
        ior,
        normal_map_channel: pbr.map_or(UvChannel::Uv0, |p| map_uv_channel(p.normal_uv_set)),
        normal_map_texture,
        occlusion_texture,
        double_sided,
        cull_mode,
        unlit,
        alpha_mode,
        depth_bias,
        uv_transform,
        ..default()
    }
}

fn node_explicit_receive_video_fusion(node: &TwinSceneNode) -> Option<bool> {
    for key in [
        "receiveVideoFusion",
        "receive-video-fusion",
        "receive_video_fusion",
    ] {
        if let Some(val) = node.extra_props.get(key) {
            match val {
                TwinPropValue::Bool(b) => return Some(*b),
                TwinPropValue::Str(s) => {
                    let norm = s.trim().to_ascii_lowercase();
                    if matches!(norm.as_str(), "true" | "1") {
                        return Some(true);
                    }
                    if matches!(norm.as_str(), "false" | "0") {
                        return Some(false);
                    }
                }
                TwinPropValue::Int(i) => return Some(*i != 0),
                _ => {}
            }
        }
    }
    None
}

/// Builds a [`PbrExtendedMaterial`] carrying full 10-section PBR parameters, AO volumes,
/// weather receivers, separate alpha mask, and fallback lightmap bindings.
#[must_use]
pub fn build_pbr_extended_material(opts: &PbrBuildOptions<'_>) -> PbrExtendedMaterial {
    let base = build_standard_material_inner(opts, false);
    let pbr = opts.pbr;

    let alpha_texture = pbr
        .and_then(|p| p.alpha_texture_url.as_deref())
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .and_then(|u| {
            let hub = opts.binary_hub?;
            hub.resolve_image(u, true)
                .or_else(|| hub.resolve_image(u, false))
        });

    let lightmap_active = pbr.is_some_and(|p| {
        p.lightmap_texture_url
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty())
            && (!p.lightmap_night_only || opts.is_night)
    });
    let lightmap_texture = if lightmap_active {
        pbr.and_then(|p| p.lightmap_texture_url.as_deref())
            .map(str::trim)
            .and_then(|u| opts.binary_hub?.resolve_image(u, false))
    } else {
        None
    };

    let (ao_centers_radius, ao_extents_intensity, ao_count) =
        AoRegionRegistry::pack_gpu_arrays(opts.ao_volumes);

    let sss_lin = pbr
        .and_then(|p| p.sss_color.as_deref())
        .and_then(parse_hex_color)
        .map(|c| c.to_linear());

    let albedo_strength = pbr.map_or(1.0, |p| {
        if p.albedo_strength.is_finite() {
            p.albedo_strength.clamp(0.0, 24.0)
        } else {
            1.0
        }
    });
    let normal_strength = pbr.map_or(1.0, |p| {
        if p.normal_strength.is_finite() {
            p.normal_strength.clamp(0.0, 4.0)
        } else {
            1.0
        }
    });
    let wetness = if opts.weather_mods.wetness.is_finite() {
        opts.weather_mods.wetness.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let snow_cover = if opts.weather_mods.snow_cover.is_finite() {
        opts.weather_mods.snow_cover.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let normal_space_is_object =
        if pbr.is_some_and(|p| p.normal_space == digitaltwin_scene::TwinNormalSpace::Object) {
            1.0
        } else {
            0.0
        };
    // When no explicit `TwinPbrMaterialConfig` is authored (e.g. embedded GLTF glass windows or
    // AlphaMode::Mask foliage cutouts), preserve `pbr_input.material.base_color.a` instead of
    // overwriting alpha with `ao_meta.w`.
    let albedo_alpha_channel = if pbr.is_none_or(|p| p.albedo_alpha_channel) {
        1.0
    } else {
        0.0
    };

    let receive_snow = if opts.node_receive_snow && pbr.is_none_or(|p| p.receive_snow) {
        1.0
    } else {
        0.0
    };
    let receive_water = if opts.node_receive_water && pbr.is_none_or(|p| p.receive_water) {
        1.0
    } else {
        0.0
    };
    let receive_ao = if opts.node_receive_ao_region && pbr.is_none_or(|p| p.receive_ao_region) {
        1.0
    } else {
        0.0
    };
    let receive_video_fusion = match node_explicit_receive_video_fusion(opts.node) {
        Some(explicit) => {
            if explicit {
                1.0
            } else {
                0.0
            }
        }
        None => {
            if pbr.is_none_or(|p| p.receive_video_fusion) {
                1.0
            } else {
                0.0
            }
        }
    };

    let depth_write_override = pbr.and_then(|p| (!p.depth_write).then_some(false));
    let fractional_depth_bias = if base.depth_bias.is_finite()
        && base.depth_bias.abs() > 1e-4
        && (base.depth_bias as i32) == 0
    {
        if base.depth_bias > 0.0 { 1 } else { -1 }
    } else {
        0
    };
    let raw_base_alpha = base.base_color.alpha();
    let effective_alpha = if raw_base_alpha.is_finite() {
        raw_base_alpha
    } else {
        1.0
    };

    let node_sweep_enabled = mat_prop_bool(
        &opts.node.extra_props,
        &[
            "techSweep",
            "tech-sweep",
            "whiteModelSweep",
            "scanLight",
            "scan-light",
        ],
    ) == Some(true);
    let node_sweep_speed = mat_prop_f32(
        &opts.node.extra_props,
        &[
            "techSweepSpeed",
            "tech-sweep-speed",
            "scanSpeed",
            "scan-speed",
        ],
    )
    .unwrap_or(0.35)
    .clamp(0.02, 10.0);
    let node_sweep_span = mat_prop_f32(
        &opts.node.extra_props,
        &[
            "techSweepHeight",
            "tech-sweep-height",
            "scanHeight",
            "scan-height",
        ],
    )
    .unwrap_or(45.0)
    .clamp(1.0, 2_000.0);
    let node_sweep_col = [
        "techSweepColor",
        "tech-sweep-color",
        "scanColor",
        "scan-color",
    ]
    .into_iter()
    .find_map(|k| match opts.node.extra_props.get(k) {
        Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => parse_hex_color(s),
        _ => None,
    })
    .map_or(Vec4::new(0.14, 0.78, 1.0, 0.55), |c| {
        let lin = c.to_linear();
        Vec4::new(lin.red, lin.green, lin.blue, 0.55)
    });
    let node_uv_spd = mat_prop_vec2(
        &opts.node.extra_props,
        &["uvSpeed", "uv-speed", "albedoUvSpeed", "albedo-uv-speed"],
    )
    .unwrap_or(Vec2::ZERO);
    let node_alpha_uv = mat_prop_vec2(
        &opts.node.extra_props,
        &[
            "alphaUvScale",
            "alpha-uv-scale",
            "opacityUvScale",
            "opacity-texture-uvScale",
        ],
    )
    .or_else(|| {
        pbr.and_then(|p| p.alpha_texture_url.as_deref())
            .is_some_and(|u| {
                u.contains("/kits/whaletwin/assets/map-tech-rings")
                    || u.contains("/kits/whaletwin/assets/map-realistic-ground")
            })
            .then_some(Vec2::ONE)
    })
    .unwrap_or(Vec2::ZERO);
    let node_normal_uv = mat_prop_vec2(
        &opts.node.extra_props,
        &[
            "normalUvScale",
            "normal-uv-scale",
            "bumpUvScale",
            "bump-texture-uvScale",
        ],
    )
    .or_else(|| {
        pbr.and_then(|p| p.normal_texture_url.as_deref())
            .is_some_and(|u| u.contains("/kits/whaletwin/assets/map-tech-normal"))
            .then_some(Vec2::splat(3.0))
    })
    .unwrap_or(Vec2::ZERO);
    let node_hud_spin_rad = mat_prop_f32(
        &opts.node.extra_props,
        &["hudSpinDegPerSec", "hud-spin-deg-per-sec", "hudRingSpinDeg"],
    )
    .map_or(0.0, |deg| deg.clamp(-360.0, 360.0).to_radians());

    PbrExtendedMaterial {
        base,
        extension: PbrSurfaceExtension {
            uniforms: PbrExtUniform {
                params0: Vec4::new(
                    albedo_strength,
                    normal_strength,
                    normal_space_is_object,
                    albedo_alpha_channel,
                ),
                params1: Vec4::new(
                    receive_snow,
                    receive_water,
                    receive_ao,
                    receive_video_fusion,
                ),
                weather_params: Vec4::new(
                    wetness,
                    snow_cover,
                    if alpha_texture.is_some() { 1.0 } else { 0.0 },
                    if lightmap_texture.is_some() { 1.0 } else { 0.0 },
                ),
                sss_and_flags: match sss_lin {
                    Some(c) => Vec4::new(c.red, c.green, c.blue, 1.0),
                    None => Vec4::ZERO,
                },
                ao_meta: Vec4::new(
                    ao_count as f32,
                    if lightmap_active { 1.0 } else { 0.0 },
                    if pbr.is_some_and(|p| p.disable_lighting) {
                        1.0
                    } else {
                        0.0
                    },
                    effective_alpha,
                ),
                ao_centers_radius,
                ao_extents_intensity,
                clip_planes: [Vec4::ZERO; 4],
                clip_and_vf_meta: Vec4::ZERO,
                vf_view_proj: Mat4::IDENTITY,
                ao_bake_params: Vec4::new(
                    if opts.selected
                        && mat_prop_bool(&opts.node.extra_props, &["highlight-on-pick"])
                            != Some(false)
                    {
                        1.0
                    } else if opts.hovered {
                        0.45
                    } else {
                        0.0
                    },
                    0.0,
                    0.0,
                    0.0,
                ),
                ao_bake_bounds: Vec4::ZERO,
                highlight_color: opts
                    .node
                    .highlight_color
                    .as_deref()
                    .or_else(|| match opts.node.extra_props.get("highlight-color") {
                        Some(TwinPropValue::Str(s)) => Some(s.as_str()),
                        _ => None,
                    })
                    .and_then(parse_hex_color)
                    .map_or(Vec4::ZERO, |c| {
                        let lin = c.to_linear();
                        Vec4::new(lin.red, lin.green, lin.blue, 1.0)
                    }),
                tech_sweep_params: if node_sweep_enabled {
                    Vec4::new(1.0, node_sweep_speed, node_sweep_span, 0.0)
                } else {
                    Vec4::ZERO
                },
                tech_sweep_color: node_sweep_col,
                uv_scroll_params: Vec4::new(
                    node_uv_spd.x.clamp(-20.0, 20.0),
                    node_uv_spd.y.clamp(-20.0, 20.0),
                    node_alpha_uv.x.max(0.0),
                    node_alpha_uv.y.max(0.0),
                ),
                extra_uv_and_spin: Vec4::new(
                    node_normal_uv.x.max(0.0),
                    node_normal_uv.y.max(0.0),
                    node_hud_spin_rad,
                    0.0,
                ),
                decal_meta: Vec4::new(
                    if mat_prop_bool(
                        &opts.node.extra_props,
                        &[
                            "receive-decal",
                            "receiveDecal",
                            "receiveDecals",
                            "receive_decals",
                        ],
                    )
                    .unwrap_or(true)
                    {
                        1.0
                    } else {
                        0.0
                    },
                    0.0,
                    0.0,
                    1.0,
                ),
                decal_world_to_local: Mat4::IDENTITY,
                holo_grid_params: Vec4::ZERO,
                holo_fresnel_color: Vec4::new(0.0, 0.0, 0.0, 2.2),
                holo_liquid_params: Vec4::ZERO,
                holo_liquid_color: Vec4::ZERO,
                vf_extra_view_projs: [Mat4::IDENTITY; 3],
                vf_extra_metas: [Vec4::ZERO; 3],
                vf_uv_rects: [Vec4::new(0.0, 0.0, 1.0, 1.0); 4],
                sss_sun_dir: Vec4::new(
                    0.4,
                    0.78,
                    0.48,
                    mat_prop_f32(
                        &opts.node.extra_props,
                        &[
                            "subsurfaceIntensity",
                            "subsurface-intensity",
                            "sssIntensity",
                            "sss-intensity",
                            "translucencyIntensity",
                        ],
                    )
                    .unwrap_or(1.0)
                    .clamp(0.1, 4.0),
                ),
                motion_and_extra: Vec4::new(1.0, 0.0, 0.0, 0.0),
            },
            alpha_texture,
            lightmap_texture,
            vf_texture: None,
            ao_bake_texture: None,
            decal_texture: None,
            depth_write_override,
            fractional_depth_bias,
        },
    }
}

/// Marker queued on non-Water mesh entities at spawn time so [`super::sync_pbr_ext_runtime`]
/// promotes `StandardMaterial` -> [`PbrExtendedMaterial`] and guards `Lightmap` on `UV_1`.
#[derive(Component, Clone)]
pub struct PendingPbrExtUpgrade {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Owning scene node ID.
    pub node_id: String,
    /// Pre-resolved 10-section extension configuration.
    pub extension: PbrSurfaceExtension,
    /// Optional Bevy [`Lightmap`] attached only when the target mesh contains `ATTRIBUTE_UV_1`.
    pub lightmap: Option<Lightmap>,
}

impl std::fmt::Debug for PendingPbrExtUpgrade {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PendingPbrExtUpgrade")
            .field("slot", &self.slot)
            .field("node_id", &self.node_id)
            .field("has_lightmap", &self.lightmap.is_some())
            .finish_non_exhaustive()
    }
}

/// Returns `true` when `mesh` carries [`Mesh::ATTRIBUTE_UV_1`] (`VERTEX_UVS_B`).
///
/// Bevy `0.20.1` sets `MeshPipelineKey::LIGHTMAPPED` whenever [`Lightmap`] is present on an
/// entity without verifying `ATTRIBUTE_UV_1`, which causes WGSL compilation to fail on `in.uv_b`
/// when `UV_1` is absent. Callers MUST only insert [`Lightmap`] when `mesh_has_uv1(mesh)` is
/// `true`; meshes without `UV_1` rely on [`PbrSurfaceExtension::lightmap_texture`] (`UV_0`
/// fallback).
#[must_use]
pub fn mesh_has_uv1(mesh: &Mesh) -> bool {
    mesh.try_attribute_option(Mesh::ATTRIBUTE_UV_1)
        .ok()
        .flatten()
        .is_some()
}

/// Builds a Bevy [`Lightmap`] component when `lightmap_texture_url` is configured and active for
/// `is_night`.
///
/// **Important**: [`Lightmap`] must ONLY be inserted onto entities whose [`Mesh`] satisfies
/// [`mesh_has_uv1`]. Meshes lacking `Mesh::ATTRIBUTE_UV_1` must omit [`Lightmap`] and use
/// [`PbrSurfaceExtension::lightmap_texture`] instead.
#[must_use]
pub fn build_lightmap_component(
    pbr: Option<&TwinPbrMaterialConfig>,
    is_night: bool,
    binary_hub: Option<&BinaryAssetHub>,
) -> Option<Lightmap> {
    build_lightmap_component_with_props(pbr, None, is_night, binary_hub)
}

/// Variant of [`build_lightmap_component`] that also honors material `extra_props` such as
/// `lightmap-bicubic` / `bicubic-sampling` / `bicubicSampling`.
#[must_use]
pub fn build_lightmap_component_with_props(
    pbr: Option<&TwinPbrMaterialConfig>,
    extra_props: Option<&std::collections::BTreeMap<String, TwinPropValue>>,
    is_night: bool,
    binary_hub: Option<&BinaryAssetHub>,
) -> Option<Lightmap> {
    let cfg = pbr?;
    if cfg.lightmap_night_only && !is_night {
        return None;
    }
    let url = cfg.lightmap_texture_url.as_deref()?.trim();
    if url.is_empty() {
        return None;
    }
    let image = binary_hub?.resolve_image(url, false)?;
    let bicubic_sampling = extra_props
        .and_then(|props| {
            mat_prop_bool(
                props,
                &[
                    "lightmap-bicubic",
                    "lightmapBicubic",
                    "bicubic-sampling",
                    "bicubicSampling",
                ],
            )
        })
        .unwrap_or(false);
    Some(Lightmap {
        image,
        uv_rect: Rect::new(0.0, 0.0, 1.0, 1.0),
        bicubic_sampling,
    })
}

#[cfg(test)]
mod tests {
    use bevy::platform::collections::HashMap;

    use bevy::asset::io::memory::Dir;
    use digitaltwin_scene::{TwinNormalSpace, TwinSceneNode};

    use super::*;

    #[test]
    fn pbr_ext_uniform_is_webgl2_16_byte_aligned() {
        PbrExtUniform::assert_uniform_compat();
    }

    #[test]
    fn ten_section_pbr_maps_uv_ior_f0_culling_alpha_and_night_lightmap() {
        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir);
        let mut images = Assets::<Image>::default();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("lm.png".to_owned(), (1, 1, vec![255, 255, 255, 255]));
        pending_rgba.insert("alpha.png".to_owned(), (1, 1, vec![128, 128, 128, 255]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);

        let pbr = TwinPbrMaterialConfig {
            ior: 1.8,
            f0_coeff: 0.08,
            backface_culling: false,
            two_sided_lighting: true,
            albedo_uv_scale: [2.0, 3.0],
            albedo_uv_offset: [0.25, 0.5],
            albedo_uv_set: 1,
            normal_uv_set: 1,
            normal_strength: 1.6,
            normal_space: TwinNormalSpace::Object,
            transparency_mode: TwinTransparencyMode::AlphaTest,
            alpha_mode: TwinAlphaBlendMode::Combine,
            alpha_texture_url: Some("alpha.png".to_owned()),
            lightmap_texture_url: Some("lm.png".to_owned()),
            lightmap_night_only: true,
            depth_write: false,
            depth_offset: 2.5,
            sss_color: Some("#ff8844".to_owned()),
            ..TwinPbrMaterialConfig::default()
        };

        let node = TwinSceneNode::default();

        // Day: night-only lightmap must be suppressed.
        assert!(build_lightmap_component(Some(&pbr), false, Some(&hub)).is_none());
        // Night: lightmap resolves cleanly.
        assert!(build_lightmap_component(Some(&pbr), true, Some(&hub)).is_some());

        let ext_mat = build_pbr_extended_material(&PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: true,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: Some(&hub),
        });

        assert!((ext_mat.base.ior - 1.8).abs() < 1e-5);
        assert!((ext_mat.base.reflectance - (0.08_f32 / 0.16).sqrt()).abs() < 1e-4);
        assert_eq!(ext_mat.base.base_color_channel, UvChannel::Uv1);
        assert_eq!(ext_mat.base.normal_map_channel, UvChannel::Uv1);
        assert!(ext_mat.base.double_sided);
        assert!(ext_mat.base.cull_mode.is_none());
        assert_eq!(ext_mat.base.alpha_mode, AlphaMode::Mask(0.5));
        assert!((ext_mat.base.depth_bias - 2.5).abs() < 1e-5);
        assert_eq!(ext_mat.extension.depth_write_override, Some(false));
        assert!(ext_mat.extension.alpha_texture.is_some());
        assert!(ext_mat.extension.lightmap_texture.is_some());
        assert!((ext_mat.extension.uniforms.params0.y - 1.6).abs() < 1e-5);
        assert!((ext_mat.extension.uniforms.params0.z - 1.0).abs() < 1e-5);
        assert!((ext_mat.extension.uniforms.sss_and_flags.w - 1.0).abs() < 1e-5);
    }

    #[test]
    fn pbr_ext_shader_uses_bevy_pbr_render_paths_and_prepass_guard() {
        let src = include_str!("pbr_ext.wgsl");
        assert!(src.contains("bevy_pbr::render::"));
        assert!(src.contains("@if(PREPASS_PIPELINE)"));
        assert!(src.contains("constants::MATERIAL_BIND_GROUP"));
        assert!(src.contains("@binding(100)"));
        assert!(!src.contains("let smooth ="));
        assert!(src.contains("let smooth_k ="));
        assert!(src.contains("@if(!LIGHTMAP && (VERTEX_UVS_A || VERTEX_UVS_B))"));
        assert!(src.contains("pbr_ext.params0.z > 0.5"));
    }

    #[test]
    fn build_pbr_extended_material_sanitizes_non_finite_uniforms_and_checks_uv1() {
        let pbr = TwinPbrMaterialConfig {
            albedo_strength: f32::NAN,
            normal_strength: f32::INFINITY,
            alpha: f32::NAN,
            metallic: f32::NEG_INFINITY,
            roughness: f32::NAN,
            emissive_intensity: f32::NAN,
            ..TwinPbrMaterialConfig::default()
        };
        let node = TwinSceneNode {
            opacity: f32::NAN,
            ..TwinSceneNode::default()
        };
        let ext_mat = build_pbr_extended_material(&PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers {
                wetness: f32::NAN,
                snow_cover: f32::INFINITY,
                ..SlotSurfaceModifiers::default()
            },
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert!(ext_mat.extension.uniforms.params0.is_finite());
        assert!(ext_mat.extension.uniforms.params1.is_finite());
        assert!(ext_mat.extension.uniforms.weather_params.is_finite());
        assert!(ext_mat.extension.uniforms.ao_meta.is_finite());
        assert!((ext_mat.extension.uniforms.params0.x - 1.0).abs() < 1e-6);
        assert!((ext_mat.extension.uniforms.params0.y - 1.0).abs() < 1e-6);

        let mut mesh = Mesh::from(Cuboid::default());
        assert!(!mesh_has_uv1(&mesh));
        let uv1 = vec![[0.0_f32, 0.0]; mesh.count_vertices()];
        mesh.insert_attribute(Mesh::ATTRIBUTE_UV_1, uv1);
        assert!(mesh_has_uv1(&mesh));
    }

    #[test]
    fn build_standard_material_uses_node_extra_props_color_override() {
        let pbr = TwinPbrMaterialConfig {
            albedo_color: "#ff0000".to_owned(),
            ..TwinPbrMaterialConfig::default()
        };
        let mut node = TwinSceneNode::default();
        node.extra_props
            .insert("color".to_owned(), TwinPropValue::Str("#22c55e".to_owned()));

        let std_mat = build_standard_material_from_pbr(&PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        let srgba = std_mat.base_color.to_srgba();
        assert!((srgba.red - (0x22 as f32 / 255.0)).abs() < 1e-3);
        assert!((srgba.green - (0xc5 as f32 / 255.0)).abs() < 1e-3);
        assert!((srgba.blue - (0x5e as f32 / 255.0)).abs() < 1e-3);

        // Invalid hex in extra_props["color"] falls back to PBR albedo_color.
        node.extra_props.insert(
            "color".to_owned(),
            TwinPropValue::Str("not-a-hex".to_owned()),
        );
        let fallback_mat = build_standard_material_from_pbr(&PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert!((fallback_mat.base_color.to_srgba().red - 1.0).abs() < 1e-3);
    }

    #[test]
    fn alpha_cutoff_and_alpha_index_depth_bias_map_cleanly() {
        assert_eq!(
            map_pbr_alpha_mode_with_cutoff(
                TwinTransparencyMode::AlphaTest,
                TwinAlphaBlendMode::Combine,
                1.0,
                0.0,
            ),
            AlphaMode::Mask(0.0)
        );
        assert_eq!(
            map_pbr_alpha_mode_with_cutoff(
                TwinTransparencyMode::AlphaTest,
                TwinAlphaBlendMode::Combine,
                1.0,
                1.0,
            ),
            AlphaMode::Mask(1.0)
        );
        assert_eq!(
            map_pbr_alpha_mode_with_cutoff(
                TwinTransparencyMode::AlphaTest,
                TwinAlphaBlendMode::Combine,
                1.0,
                f32::NAN,
            ),
            AlphaMode::Mask(0.5)
        );

        let low = apply_alpha_index_depth_bias(0.0, AlphaMode::Blend, 1);
        let high = apply_alpha_index_depth_bias(0.0, AlphaMode::Blend, 10);
        assert!(high > low);
        assert_eq!(
            apply_alpha_index_depth_bias(0.5, AlphaMode::Opaque, 10),
            0.5
        );
    }

    #[test]
    fn compute_alpha_index_sort_depth_bias_clamps_and_preserves_base_offset() {
        assert_eq!(
            compute_alpha_index_sort_depth_bias(2.5, 1),
            2.5 + ALPHA_INDEX_SORT_STRIDE
        );
        assert_eq!(
            compute_alpha_index_sort_depth_bias(f32::NAN, -2),
            -2.0 * ALPHA_INDEX_SORT_STRIDE
        );
        assert_eq!(
            compute_alpha_index_sort_depth_bias(0.0, i32::MAX),
            MAX_ALPHA_INDEX_SORT_BIAS
        );
        assert_eq!(
            compute_alpha_index_sort_depth_bias(0.0, i32::MIN),
            -MAX_ALPHA_INDEX_SORT_BIAS
        );
    }

    #[test]
    fn alpha_index_sort_order_overrides_camera_distance_in_transparent_3d() {
        use bevy::render::{
            render_phase::{
                DrawFunctionId, PhaseItemExtraIndex, SortedPhaseItem, SortedRenderPhase,
                ViewRangefinder3d,
            },
            render_resource::CachedRenderPipelineId,
            view::RetainedViewEntity,
        };

        // Camera at (11, 8.5, 13) looking at (0, 0.7, 0) — exact T2-07-06 default camera geometry.
        let cam_tf =
            Transform::from_xyz(11.0, 8.5, 13.0).looking_at(Vec3::new(0.0, 0.7, 0.0), Vec3::Y);
        let world_from_view = cam_tf.compute_affine();
        let rangefinder = ViewRangefinder3d::from_world_from_view(&world_from_view);

        let plane0_center = Vec3::new(0.0, 0.05, 0.0);
        let plane1_center = Vec3::new(2.0, 0.05, 0.05);
        // Without alphaIndex, Plane 1 is ~1.18 m closer to the camera (less negative view_z).
        assert!(rangefinder.distance(&plane1_center) > rangefinder.distance(&plane0_center));

        let mut render_world = World::new();
        let main_plane0 = Entity::from_raw_u32(10).expect("entity");
        let main_plane1 = Entity::from_raw_u32(11).expect("entity");

        // Plane 0 has AlphaIndexSortOrder(1); Plane 1 has alpha_index = 0 (no component).
        render_world.spawn((MainEntity::from(main_plane0), AlphaIndexSortOrder(1)));
        let render_plane1 = render_world.spawn(MainEntity::from(main_plane1)).id();

        let view_key = RetainedViewEntity::new(
            MainEntity::from(Entity::from_raw_u32(1).expect("cam")),
            None,
            0,
        );
        let mut phases = ViewSortedRenderPhases::<Transparent3d>::default();
        let mut phase = SortedRenderPhase::<Transparent3d>::default();
        let dummy_pipeline = CachedRenderPipelineId::INVALID;
        let dummy_draw = DrawFunctionId(0);

        phase.add_retained(Transparent3d {
            sorting_info: TransparentSortingInfo3d::Sorted {
                mesh_center: plane0_center,
                depth_bias: 2.5,
            },
            distance: 0.0,
            pipeline: dummy_pipeline,
            entity: (Entity::PLACEHOLDER, MainEntity::from(main_plane0)),
            draw_function: dummy_draw,
            batch_range: 0..1,
            extra_index: PhaseItemExtraIndex::None,
            indexed: true,
        });
        phase.add_retained(Transparent3d {
            sorting_info: TransparentSortingInfo3d::Sorted {
                mesh_center: plane1_center,
                depth_bias: 0.0,
            },
            distance: 0.0,
            pipeline: dummy_pipeline,
            entity: (Entity::PLACEHOLDER, MainEntity::from(main_plane1)),
            draw_function: dummy_draw,
            batch_range: 0..1,
            extra_index: PhaseItemExtraIndex::None,
            indexed: true,
        });
        phases.insert(view_key, phase);
        render_world.insert_resource(phases);

        let mut schedule = Schedule::default();
        schedule.add_systems(apply_alpha_index_to_transparent_3d);

        // Run twice to verify retained Transparent3d items do not accumulate bias across frames.
        schedule.run(&mut render_world);
        schedule.run(&mut render_world);

        {
            let mut phases_res =
                render_world.resource_mut::<ViewSortedRenderPhases<Transparent3d>>();
            let view_phase = phases_res.get_mut(&view_key).expect("phase");
            for item in view_phase.items.values_mut() {
                item.distance = item.sorting_info.sort_distance(&rangefinder);
            }
            Transparent3d::sort(&mut view_phase.items);

            let ordered_main: Vec<MainEntity> = view_phase
                .items
                .values()
                .map(|item| item.entity.1)
                .collect();
            // Plane 1 (alpha_index = 0) sorts first (drawn behind), Plane 0 (alpha_index = 1) sorts last (drawn on top).
            assert_eq!(
                ordered_main,
                vec![MainEntity::from(main_plane1), MainEntity::from(main_plane0)]
            );
            let p0_item = view_phase
                .items
                .get(&(Entity::PLACEHOLDER, MainEntity::from(main_plane0)))
                .expect("p0");
            let p1_item = view_phase
                .items
                .get(&(Entity::PLACEHOLDER, MainEntity::from(main_plane1)))
                .expect("p1");
            assert!(p0_item.distance > p1_item.distance);
            if let TransparentSortingInfo3d::Sorted { depth_bias, .. } = p0_item.sorting_info {
                assert!((depth_bias - (2.5 + ALPHA_INDEX_SORT_STRIDE)).abs() < 1e-3);
            } else {
                panic!("expected Sorted info");
            }
        }

        // Now give Plane 1 AlphaIndexSortOrder(10) and verify Plane 1 flips back on top of Plane 0.
        render_world
            .entity_mut(render_plane1)
            .insert(AlphaIndexSortOrder(10));
        schedule.run(&mut render_world);

        {
            let mut phases_res =
                render_world.resource_mut::<ViewSortedRenderPhases<Transparent3d>>();
            let view_phase = phases_res.get_mut(&view_key).expect("phase");
            for item in view_phase.items.values_mut() {
                item.distance = item.sorting_info.sort_distance(&rangefinder);
            }
            Transparent3d::sort(&mut view_phase.items);
            let ordered_after_flip: Vec<MainEntity> = view_phase
                .items
                .values()
                .map(|item| item.entity.1)
                .collect();
            assert_eq!(
                ordered_after_flip,
                vec![MainEntity::from(main_plane0), MainEntity::from(main_plane1)]
            );
        }

        // Removing AlphaIndexSortOrder restores base depth_bias cleanly.
        render_world
            .entity_mut(render_plane1)
            .remove::<AlphaIndexSortOrder>();
        schedule.run(&mut render_world);
        let phases_res = render_world.resource::<ViewSortedRenderPhases<Transparent3d>>();
        let p1_restored = phases_res
            .get(&view_key)
            .expect("phase")
            .items
            .get(&(Entity::PLACEHOLDER, MainEntity::from(main_plane1)))
            .expect("p1");
        if let TransparentSortingInfo3d::Sorted { depth_bias, .. } = p1_restored.sorting_info {
            assert!(depth_bias.abs() < 1e-5);
        } else {
            panic!("expected Sorted info");
        }
    }

    #[test]
    fn receive_video_fusion_honors_node_extra_props_with_and_without_material() {
        let mut node_no_mat_false = TwinSceneNode::default();
        node_no_mat_false
            .extra_props
            .insert("receiveVideoFusion".into(), TwinPropValue::Bool(false));
        let ext_no_mat_false = build_pbr_extended_material(&PbrBuildOptions {
            node: &node_no_mat_false,
            pbr: None,
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert_eq!(ext_no_mat_false.extension.uniforms.params1.w, 0.0);

        let pbr_disabled = TwinPbrMaterialConfig {
            receive_video_fusion: false,
            ..TwinPbrMaterialConfig::default()
        };
        let mut node_override_true = TwinSceneNode::default();
        node_override_true
            .extra_props
            .insert("receive-video-fusion".into(), TwinPropValue::Bool(true));
        let ext_override_true = build_pbr_extended_material(&PbrBuildOptions {
            node: &node_override_true,
            pbr: Some(&pbr_disabled),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert_eq!(ext_override_true.extension.uniforms.params1.w, 1.0);

        let node_inherit = TwinSceneNode::default();
        let ext_inherit_false = build_pbr_extended_material(&PbrBuildOptions {
            node: &node_inherit,
            pbr: Some(&pbr_disabled),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert_eq!(ext_inherit_false.extension.uniforms.params1.w, 0.0);
    }

    #[test]
    fn ext_alpha_and_lightmap_apply_uv_transform_and_strengths_preserve_relief() {
        let frag_src = include_str!("pbr_ext.wgsl");
        let prepass_src = include_str!("pbr_ext_prepass.wesl");

        // `pbr_input_from_standard_material` populates `uv_transform` before ext samplers run.
        let pbr_init_pos = frag_src
            .find("pbr_input_from_standard_material(in, is_front)")
            .expect("pbr_input init");
        let alpha_sample_pos = frag_src
            .find("textureSampleLevel(ext_alpha_texture")
            .expect("ext_alpha sample");
        let lm_sample_pos = frag_src
            .find("textureSampleLevel(ext_lightmap_texture")
            .expect("ext_lightmap sample");
        assert!(alpha_sample_pos > pbr_init_pos);
        assert!(lm_sample_pos > pbr_init_pos);
        assert!(frag_src.contains("(pbr_input.material.uv_transform * vec3<f32>(in.uv, 1.0)).xy"));
        assert!(
            frag_src.contains("(pbr_input.material.uv_transform * vec3<f32>(in.uv_b, 1.0)).xy")
        );
        assert!(frag_src.contains("n_para + n_tan * n_strength"));
        assert!(prepass_src.contains("ext_alpha_texture"));
        assert!(prepass_src.contains("uv_transform * vec3(in.uv, 1.0)"));

        let pbr = TwinPbrMaterialConfig {
            albedo_strength: 1.85,
            normal_strength: 2.75,
            ..TwinPbrMaterialConfig::default()
        };
        let node = TwinSceneNode::default();
        let opts = PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        };
        let std_mat = build_standard_material_from_pbr(&opts);
        assert!(
            std_mat.base_color.to_linear().red > 1.5,
            "albedo_strength > 1.0 must brighten without clamping to 1.0"
        );
        let ext_mat = build_pbr_extended_material(&opts);
        assert!((ext_mat.extension.uniforms.params0.x - 1.85).abs() < 1e-5);
        assert!((ext_mat.extension.uniforms.params0.y - 2.75).abs() < 1e-5);
    }

    #[test]
    fn clearcoat_wires_for_glossy_dielectric_glass_polished_stone_and_ssr() {
        let make_opts = |pbr: &TwinPbrMaterialConfig, allow_day: bool, node: &TwinSceneNode| {
            build_standard_material_from_pbr(&PbrBuildOptions {
                node,
                pbr: Some(pbr),
                ao_volumes: &[],
                is_night: false,
                weather_mods: SlotSurfaceModifiers::default(),
                selected: false,
                hovered: false,
                allow_daytime_reflection: allow_day,
                node_receive_water: true,
                node_receive_snow: true,
                node_receive_ao_region: true,
                binary_hub: None,
            })
        };
        let node = TwinSceneNode::default();

        // Glass material: low roughness, low metallic, IOR >= 1.45 -> crisp clearcoat.
        let glass = TwinPbrMaterialConfig {
            roughness: 0.05,
            metallic: 0.05,
            ior: 1.52,
            alpha: 0.25,
            transparency_mode: TwinTransparencyMode::AlphaBlend,
            ..TwinPbrMaterialConfig::default()
        };
        let glass_mat = make_opts(&glass, true, &node);
        assert!(glass_mat.clearcoat > 0.85);
        assert!(glass_mat.clearcoat_perceptual_roughness <= 0.1);

        // Polished stone / marble: roughness = 0.22 <= 0.25, metallic = 0.02, ior = 1.5.
        let marble = TwinPbrMaterialConfig {
            roughness: 0.22,
            metallic: 0.02,
            ior: 1.5,
            ..TwinPbrMaterialConfig::default()
        };
        let marble_mat = make_opts(&marble, true, &node);
        assert!(marble_mat.clearcoat > 0.5);
        assert!(marble_mat.clearcoat_perceptual_roughness < 0.12);

        // SSR enabled enables clearcoat even at moderate roughness/metallic.
        let ssr_pbr = TwinPbrMaterialConfig {
            roughness: 0.45,
            metallic: 0.75,
            ior: 1.3,
            ssr_enabled: true,
            ..TwinPbrMaterialConfig::default()
        };
        let ssr_mat = make_opts(&ssr_pbr, true, &node);
        assert!(ssr_mat.clearcoat >= 0.45);
        assert!(ssr_mat.clearcoat_perceptual_roughness <= 0.25);

        // Matte surface or daytime-reflection-suppressed node disables clearcoat.
        let matte = TwinPbrMaterialConfig {
            roughness: 0.78,
            metallic: 0.0,
            ior: 1.5,
            ..TwinPbrMaterialConfig::default()
        };
        assert_eq!(make_opts(&matte, true, &node).clearcoat, 0.0);
        assert_eq!(make_opts(&glass, false, &node).clearcoat, 0.0);

        let unlit_glass = TwinPbrMaterialConfig {
            unlit: true,
            ..glass
        };
        assert_eq!(make_opts(&unlit_glass, true, &node).clearcoat, 0.0);
    }

    #[test]
    fn decal_pbr_config_wires_alpha_channel_blend_no_depth_write_and_depth_bias() {
        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir);
        let mut images = Assets::<Image>::default();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert(
            "decal.webp".to_owned(),
            (
                2,
                2,
                vec![255, 255, 255, 180, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0],
            ),
        );
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);

        let decal_pbr = TwinPbrMaterialConfig {
            albedo_texture_url: Some("decal.webp".to_owned()),
            albedo_uv_scale: [2.0, 3.0],
            albedo_uv_offset: [0.1, 0.2],
            albedo_alpha_channel: true,
            transparency_mode: TwinTransparencyMode::AlphaBlend,
            alpha_mode: TwinAlphaBlendMode::Combine,
            depth_write: false,
            depth_offset: 0.5,
            ..TwinPbrMaterialConfig::default()
        };
        let node = TwinSceneNode::default();
        let ext_mat = build_pbr_extended_material(&PbrBuildOptions {
            node: &node,
            pbr: Some(&decal_pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: Some(&hub),
        });

        assert!(ext_mat.base.base_color_texture.is_some());
        assert_eq!(ext_mat.base.alpha_mode, AlphaMode::Blend);
        assert_eq!(ext_mat.extension.depth_write_override, Some(false));
        assert!((ext_mat.base.depth_bias - 0.5).abs() < 1e-5);
        assert_eq!(ext_mat.extension.fractional_depth_bias, 1);
        let key = PbrExtKey::from(&ext_mat.extension);
        assert_eq!(key.depth_write_override, Some(false));
        assert_eq!(key.fractional_depth_bias, 1);
        assert!((ext_mat.extension.uniforms.params0.w - 1.0).abs() < 1e-5);
        assert_eq!(
            ext_mat.base.uv_transform,
            Affine2::from_scale_angle_translation(Vec2::new(2.0, 3.0), 0.0, Vec2::new(0.1, 0.2))
        );
    }

    #[test]
    fn emissive_texture_with_black_color_uses_white_emissive_multiplier() {
        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir);
        let mut images = Assets::<Image>::default();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("glow.png".to_owned(), (1, 1, vec![0, 255, 128, 255]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);

        let pbr = TwinPbrMaterialConfig {
            emissive_color: "#000000".to_owned(),
            emissive_intensity: 2.5,
            emissive_texture_url: Some("glow.png".to_owned()),
            ..TwinPbrMaterialConfig::default()
        };
        let node = TwinSceneNode::default();
        let mat = build_standard_material_from_pbr(&PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: Some(&hub),
        });
        assert!(mat.emissive_texture.is_some());
        assert!((mat.emissive.red - 2.5).abs() < 1e-4);
        assert!((mat.emissive.green - 2.5).abs() < 1e-4);
        assert!((mat.emissive.blue - 2.5).abs() < 1e-4);
    }

    #[test]
    fn large_ground_plane_scales_non_grid_uv_and_keeps_grid_uv_unscaled() {
        let ground_node = TwinSceneNode {
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1000.0,
                height: 0.1,
                depth: 1000.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 0.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };
        let brick_pbr = TwinPbrMaterialConfig {
            albedo_texture_url: Some("/kits/bricks.jpg".to_owned()),
            albedo_uv_scale: [1.0, 1.0],
            ..TwinPbrMaterialConfig::default()
        };
        let brick_mat = build_standard_material_from_pbr(&PbrBuildOptions {
            node: &ground_node,
            pbr: Some(&brick_pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert_eq!(brick_mat.uv_transform.matrix2.x_axis.x, 200.0);
        assert_eq!(brick_mat.uv_transform.matrix2.y_axis.y, 200.0);

        let grid_pbr = TwinPbrMaterialConfig {
            albedo_texture_url: Some(BUILTIN_GROUND_GRID_ALIAS.to_owned()),
            albedo_uv_scale: [1.0, 1.0],
            ..TwinPbrMaterialConfig::default()
        };
        let grid_mat = build_standard_material_from_pbr(&PbrBuildOptions {
            node: &ground_node,
            pbr: Some(&grid_pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert_eq!(grid_mat.uv_transform.matrix2.x_axis.x, 1.0);
        assert_eq!(grid_mat.uv_transform.matrix2.y_axis.y, 1.0);
    }

    #[test]
    fn selection_and_hover_encode_golden_rim_without_blue_emissive_wash() {
        let node = TwinSceneNode {
            id: "car-1".to_owned(),
            name: "car".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Primitive,
            ..TwinSceneNode::default()
        };
        let selected_ext = build_pbr_extended_material(&PbrBuildOptions {
            node: &node,
            pbr: None,
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: true,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert_eq!(selected_ext.extension.uniforms.ao_bake_params.x, 1.0);
        assert_eq!(selected_ext.base.emissive, LinearRgba::BLACK);

        let hovered_ext = build_pbr_extended_material(&PbrBuildOptions {
            node: &node,
            pbr: None,
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: true,
            allow_daytime_reflection: true,
            node_receive_water: true,
            node_receive_snow: true,
            node_receive_ao_region: true,
            binary_hub: None,
        });
        assert!((hovered_ext.extension.uniforms.ao_bake_params.x - 0.45).abs() < 1e-6);
        assert_eq!(hovered_ext.base.emissive, LinearRgba::BLACK);
    }

    #[test]
    fn apply_material_extra_props_wires_wireframe_specular_daytime_and_refraction() {
        let mut mat_def = digitaltwin_scene::TwinMaterialDef {
            id: "mat-ext".to_owned(),
            name: "Glass".to_owned(),
            ..digitaltwin_scene::TwinMaterialDef::default()
        };
        assert!(!material_requests_wireframe(&mat_def));

        mat_def.extra_props.insert(
            "reflectionColor".to_owned(),
            TwinPropValue::Str("#ff8800".to_owned()),
        );
        mat_def
            .extra_props
            .insert("specularIntensity".to_owned(), TwinPropValue::Float(0.25));
        mat_def.extra_props.insert(
            "reflection-at-daytime".to_owned(),
            TwinPropValue::Bool(true),
        );
        mat_def
            .extra_props
            .insert("refractionEnabled".to_owned(), TwinPropValue::Bool(true));
        mat_def
            .extra_props
            .insert("refractionIntensity".to_owned(), TwinPropValue::Float(0.72));
        mat_def.extra_props.insert(
            "refraction-link-alpha".to_owned(),
            TwinPropValue::Bool(true),
        );
        mat_def
            .extra_props
            .insert("wireframe".to_owned(), TwinPropValue::Bool(true));

        assert!(material_requests_wireframe(&mat_def));

        let mut day_mat = StandardMaterial {
            reflectance: 0.8,
            clearcoat: 0.6,
            ..default()
        };
        apply_material_extra_props(&mut day_mat, &mat_def.extra_props, false);
        assert!((day_mat.reflectance - 0.4).abs() < 1e-5);
        assert!((day_mat.clearcoat - 0.6).abs() < 1e-5);
        assert!((day_mat.specular_transmission - 0.72).abs() < 1e-5);
        assert_eq!(day_mat.alpha_mode, AlphaMode::Blend);
        assert!(day_mat.unlit);

        let mut night_mat = StandardMaterial {
            reflectance: 0.8,
            clearcoat: 0.6,
            ..default()
        };
        apply_material_extra_props(&mut night_mat, &mat_def.extra_props, true);
        assert_eq!(night_mat.reflectance, 0.0);
        assert_eq!(night_mat.clearcoat, 0.0);
    }

    #[test]
    fn large_clamped_decal_ground_preserves_unit_uv_scale_without_tiling() {
        let mut node = TwinSceneNode {
            id: "node-realistic-map-ground".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Primitive,
            payload: Some(digitaltwin_scene::TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 55.0,
                height: 0.01,
                depth: 55.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 1,
                reflection_thickness: 1.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("lockUvScale".to_owned(), TwinPropValue::Bool(true));

        let pbr = TwinPbrMaterialConfig {
            albedo_color: "#667880".to_owned(),
            albedo_texture_url: Some("/kits/whaletwin/assets/map-realistic-ground.webp".to_owned()),
            albedo_uv_scale: [1.0, 1.0],
            albedo_strength: 0.32,
            albedo_alpha_channel: true,
            transparency_mode: TwinTransparencyMode::AlphaBlend,
            ..TwinPbrMaterialConfig::default()
        };

        let std_mat = build_standard_material_from_pbr(&PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: crate::env::SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: false,
            node_receive_snow: false,
            node_receive_ao_region: false,
            binary_hub: None,
        });
        assert_eq!(std_mat.uv_transform, Affine2::IDENTITY);
        assert_eq!(std_mat.alpha_mode, AlphaMode::Blend);
    }

    #[test]
    fn extra_uniform_props_wire_opacity_level_rgb_luma_video_style_and_high_albedo_strength() {
        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir);
        let mut images = Assets::<Image>::default();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("alpha.png".to_owned(), (1, 1, vec![200, 100, 50, 255]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);

        let pbr = TwinPbrMaterialConfig {
            albedo_color: "#ffffff".to_owned(),
            albedo_strength: 12.0,
            transparency_mode: TwinTransparencyMode::AlphaBlend,
            alpha_texture_url: Some("alpha.png".to_owned()),
            ..TwinPbrMaterialConfig::default()
        };
        let node = TwinSceneNode::default();
        let opts = PbrBuildOptions {
            node: &node,
            pbr: Some(&pbr),
            ao_volumes: &[],
            is_night: false,
            weather_mods: SlotSurfaceModifiers::default(),
            selected: false,
            hovered: false,
            allow_daytime_reflection: true,
            node_receive_water: false,
            node_receive_snow: false,
            node_receive_ao_region: false,
            binary_hub: Some(&hub),
        };
        let std_mat = build_standard_material_from_pbr(&opts);
        let mut ext_mat = build_pbr_extended_material(&opts);

        // Multiplicative albedo_strength > 8.0 must not clip below 24.0 on either CPU or GPU path.
        assert!((std_mat.base_color.to_linear().red - 12.0).abs() < 1e-4);
        assert!((ext_mat.extension.uniforms.params0.x - 12.0).abs() < 1e-4);

        let mut extra = std::collections::BTreeMap::new();
        extra.insert("hudSpinDegPerSec".to_owned(), TwinPropValue::Float(15.0));
        extra.insert(
            "opacity-texture-level".to_owned(),
            TwinPropValue::Float(2.5),
        );
        extra.insert(
            "opacity-getAlphaFromRGB".to_owned(),
            TwinPropValue::Bool(true),
        );
        extra.insert(
            "albedo-video-style".to_owned(),
            TwinPropValue::Str("loop".to_owned()),
        );
        apply_material_ext_uniform_props(&mut ext_mat.extension, &extra);

        assert!((ext_mat.extension.uniforms.weather_params.z - (-2.5)).abs() < 1e-4);
        assert!(
            (ext_mat.extension.uniforms.extra_uv_and_spin.z - 15.0_f32.to_radians()).abs() < 1e-5
        );

        // Switching video playback mode away from "loop" pauses GPU HUD rotation.
        extra.insert(
            "albedo-video-style".to_owned(),
            TwinPropValue::Str("stop".to_owned()),
        );
        extra.insert(
            "opacity-getAlphaFromRGB".to_owned(),
            TwinPropValue::Bool(false),
        );
        apply_material_ext_uniform_props(&mut ext_mat.extension, &extra);

        assert!((ext_mat.extension.uniforms.weather_params.z - 2.5).abs() < 1e-4);
        assert_eq!(ext_mat.extension.uniforms.extra_uv_and_spin.z, 0.0);
    }

    #[test]
    fn lightmap_level_bicubic_and_holo_grid_liquid_props_pack_cleanly() {
        PbrExtUniform::assert_uniform_compat();
        let mut hub = BinaryAssetHub::with_dir(Dir::default());
        let mut images = Assets::<Image>::default();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert("lm_baked.png".to_owned(), (1, 1, vec![255, 255, 255, 255]));
        hub.ingest_pending_assets(&mut HashMap::new(), &pending_rgba, None, &mut images);
        let pbr = TwinPbrMaterialConfig {
            lightmap_texture_url: Some("lm_baked.png".to_owned()),
            ..TwinPbrMaterialConfig::default()
        };
        let mut extra = std::collections::BTreeMap::new();
        extra.insert(
            "lightmap-texture-level".to_owned(),
            TwinPropValue::Float(1.75),
        );
        extra.insert("lightmap-bicubic".to_owned(), TwinPropValue::Bool(true));
        extra.insert("holo-grid".to_owned(), TwinPropValue::Bool(true));
        extra.insert(
            "holo-grid-density".to_owned(),
            TwinPropValue::FloatList(vec![24.0, 12.0]),
        );
        extra.insert("holo-grid-width".to_owned(), TwinPropValue::Float(0.06));
        extra.insert(
            "holo-grid-color".to_owned(),
            TwinPropValue::Str("#2ea8ff".to_owned()),
        );
        extra.insert("holo-grid-strength".to_owned(), TwinPropValue::Float(2.5));
        extra.insert("liquid-level".to_owned(), TwinPropValue::Float(0.45));
        extra.insert("liquid-y-min".to_owned(), TwinPropValue::Float(1.0));
        extra.insert("liquid-y-max".to_owned(), TwinPropValue::Float(9.0));
        extra.insert(
            "liquid-color".to_owned(),
            TwinPropValue::Str("#ff8822".to_owned()),
        );

        let lm = build_lightmap_component_with_props(Some(&pbr), Some(&extra), true, Some(&hub))
            .expect("lightmap component");
        assert!(lm.bicubic_sampling);

        let mut ext = PbrSurfaceExtension::default();
        apply_material_ext_uniform_props(&mut ext, &extra);
        assert!((ext.uniforms.decal_meta.w - 1.75).abs() < 1e-5);
        assert_eq!(ext.uniforms.holo_grid_params.x, 1.0);
        assert!((ext.uniforms.holo_grid_params.y - 24.0).abs() < 1e-5);
        assert!((ext.uniforms.holo_grid_params.z - 12.0).abs() < 1e-5);
        assert!(ext.uniforms.holo_fresnel_color.z > 1.0);
        assert_eq!(ext.uniforms.holo_liquid_params.x, 1.0);
        assert!((ext.uniforms.holo_liquid_params.y - 0.45).abs() < 1e-5);
        assert!((ext.uniforms.holo_liquid_params.z - 1.0).abs() < 1e-5);
        assert!((ext.uniforms.holo_liquid_params.w - 9.0).abs() < 1e-5);
    }

    #[test]
    fn pbr_ext_and_prepass_shaders_compile_through_wesl_across_webgpu_webgl2_and_motion_vectors() {
        use bevy::{
            asset::uuid::Uuid,
            render::render_resource::ShaderSize,
            shader::{ShaderCache, ShaderCacheSource, ShaderDefVal, ValidateShader},
        };

        // Verify strict 16-byte WebGL2 std140 uniform layout (1072 bytes = 67 × vec4<f32>).
        PbrExtUniform::assert_uniform_compat();
        assert_eq!(
            PbrExtUniform::SHADER_SIZE.get(),
            1072,
            "PbrExtUniform GPU layout must stay exactly 1072 bytes (16-byte aligned)"
        );

        let mut cache: ShaderCache<String, ()> = ShaderCache::new(
            (),
            |_dev, source, _validate: &ValidateShader| match source {
                ShaderCacheSource::Wgsl(wgsl) => Ok(wgsl),
                ShaderCacheSource::SpirV(_) => Ok(String::new()),
            },
        );
        let stub_modules: &[(&str, &str)] = &[
            (
                "embedded://bevy_render/bindless.wesl",
                r#"
@group(2) @binding(1) var bindless_samplers_filtering: binding_array<sampler>;
@group(2) @binding(2) var bindless_textures_2d: binding_array<texture_2d<f32>>;
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_types.wesl",
                r#"
const STANDARD_MATERIAL_FLAGS_BASE_COLOR_TEXTURE_BIT: u32 = 1u;
const STANDARD_MATERIAL_FLAGS_DOUBLE_SIDED_BIT: u32 = 2u;
const STANDARD_MATERIAL_FLAGS_UNLIT_BIT: u32 = 4u;
struct StandardMaterial {
    base_color: vec4<f32>,
    emissive: vec4<f32>,
    perceptual_roughness: f32,
    reflectance: vec3<f32>,
    flags: u32,
    alpha_cutoff: f32,
    uv_transform: mat3x3<f32>,
}
struct PbrInput {
    material: StandardMaterial,
    N: vec3<f32>,
    V: vec3<f32>,
    world_position: vec4<f32>,
    world_normal: vec3<f32>,
    diffuse_occlusion: vec3<f32>,
    specular_occlusion: f32,
    flags: u32,
}
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_bindings.wesl",
                r#"
import bevy_pbr::render::pbr_types::StandardMaterial;
struct MaterialIndices {
    material: u32,
    base_color_texture: u32,
    base_color_sampler: u32,
    normal_map_texture: u32,
    normal_map_sampler: u32,
}
@group(2) @binding(0) var<uniform> material: StandardMaterial;
@group(2) @binding(1) var base_color_texture: texture_2d<f32>;
@group(2) @binding(2) var base_color_sampler: sampler;
@group(2) @binding(3) var normal_map_texture: texture_2d<f32>;
@group(2) @binding(4) var normal_map_sampler: sampler;
@group(2) @binding(5) var<storage> material_array: array<StandardMaterial>;
@group(2) @binding(6) var<storage> material_indices: array<MaterialIndices>;
"#,
            ),
            (
                "embedded://bevy_pbr/render/mesh_bindings.wesl",
                r#"
struct Mesh {
    flags: u32,
    material_and_lightmap_bind_group_slot: u32,
}
@group(1) @binding(0) var<storage> mesh: array<Mesh>;
"#,
            ),
            (
                "embedded://bevy_pbr/render/mesh_view_bindings.wesl",
                r#"
struct View {
    mip_bias: f32,
}
@group(0) @binding(0) var<uniform> view: View;
"#,
            ),
            (
                "embedded://bevy_pbr/render/mesh_functions.wesl",
                r#"
fn mesh_normal_local_to_world(normal: vec3<f32>, instance_index: u32) -> vec3<f32> { return normal; }
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_functions.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
struct SampleBias { mip_bias: f32 }
fn alpha_discard(flags: u32, alpha_cutoff: f32, color: vec4<f32>) -> vec4<f32> { return color; }
fn apply_pbr_lighting(in_pbr: PbrInput) -> vec4<f32> { return in_pbr.material.base_color; }
fn main_pass_post_lighting_processing(in_pbr: PbrInput, color: vec4<f32>) -> vec4<f32> { return color; }
fn winding_corrected_front_facing(flags: u32, is_front: bool) -> bool { return is_front; }
fn prepare_world_normal(n: vec3<f32>, double_sided: bool, is_front: bool) -> vec3<f32> { return n; }
fn calculate_tbn_mikktspace(n: vec3<f32>, tangent: vec4<f32>) -> mat3x3<f32> { return mat3x3<f32>(); }
fn apply_normal_mapping(flags: u32, tbn: mat3x3<f32>, double_sided: bool, is_front: bool, nt: vec3<f32>) -> vec3<f32> { return nt; }
fn visibility_range_dither(pos: vec4<f32>, level: i32) {}
"#,
            ),
            (
                "embedded://bevy_pbr/render/forward_io.wesl",
                r#"
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec4<f32>,
    @location(1) world_normal: vec3<f32>,
    @if(VERTEX_UVS_A) @location(2) uv: vec2<f32>,
    @if(VERTEX_UVS_B) @location(3) uv_b: vec2<f32>,
    @if(VERTEX_TANGENTS) @location(4) world_tangent: vec4<f32>,
    @location(6) @interpolate(flat) instance_index: u32,
}
struct FragmentOutput {
    @location(0) color: vec4<f32>,
}
"#,
            ),
            (
                "embedded://bevy_pbr/prepass/io.wesl",
                r#"
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec4<f32>,
    @location(1) world_normal: vec3<f32>,
    @if(VERTEX_UVS_A) @location(2) uv: vec2<f32>,
    @if(VERTEX_UVS_B) @location(3) uv_b: vec2<f32>,
    @if(VERTEX_TANGENTS) @location(4) world_tangent: vec4<f32>,
    @if(MOTION_VECTOR_PREPASS) @location(5) previous_world_position: vec4<f32>,
    @location(6) @interpolate(flat) instance_index: u32,
    @if(VISIBILITY_RANGE_DITHER) @location(7) @interpolate(flat) visibility_range_dither: i32,
    @if(UNCLIPPED_DEPTH_ORTHO_EMULATION) @location(8) unclipped_depth: f32,
}
struct FragmentOutput {
    @if(NORMAL_PREPASS) @location(0) normal: vec4<f32>,
    @if(MOTION_VECTOR_PREPASS) @location(1) motion_vector: vec2<f32>,
    @location(2) deferred: vec4<u32>,
    @if(UNCLIPPED_DEPTH_ORTHO_EMULATION) @builtin(frag_depth) frag_depth: f32,
}
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_prepass_functions.wesl",
                r#"
fn prepass_alpha_discard(flags: u32, alpha_cutoff: f32, color: vec4<f32>) {}
fn calculate_motion_vector(world_pos: vec4<f32>, prev_world_pos: vec4<f32>) -> vec2<f32> {
    return (world_pos.xy - prev_world_pos.xy);
}
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_fragment.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
@if(PREPASS_PIPELINE)
import bevy_pbr::prepass::io::VertexOutput;
@else
import bevy_pbr::render::forward_io::VertexOutput;
fn pbr_input_from_standard_material(in_v: VertexOutput, is_front: bool) -> PbrInput {
    var out: PbrInput;
    return out;
}
"#,
            ),
            (
                "embedded://bevy_pbr/decal/clustered.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
fn apply_decals(pbr_input: ptr<function, PbrInput>) {}
"#,
            ),
            (
                "embedded://bevy_pbr/deferred/functions.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
import bevy_pbr::prepass::io::{VertexOutput, FragmentOutput};
fn deferred_output(in_v: VertexOutput, pbr_input: PbrInput) -> FragmentOutput {
    var out: FragmentOutput;
    return out;
}
"#,
            ),
        ];
        for (idx, (path, stub_src)) in stub_modules.iter().enumerate() {
            let id = AssetId::Uuid {
                uuid: Uuid::from_u128(0x7062_725f_6578_745f_7374_7562_0000_0001 + idx as u128),
            };
            cache.set_shader(id, Shader::from_wesl(*stub_src, *path));
        }
        let main_id = PBR_EXT_SHADER_HANDLE.id();
        cache.set_shader(
            main_id,
            Shader::from_wesl(include_str!("pbr_ext.wgsl"), "materials/pbr_ext.wgsl"),
        );
        let prepass_id = PBR_EXT_PREPASS_SHADER_HANDLE.id();
        cache.set_shader(
            prepass_id,
            Shader::from_wesl(
                include_str!("pbr_ext_prepass.wesl"),
                "materials/pbr_ext_prepass.wesl",
            ),
        );

        let common_defs = || {
            vec![
                ShaderDefVal::UInt("MATERIAL_BIND_GROUP".into(), 2),
                ShaderDefVal::from("VERTEX_UVS_A"),
                ShaderDefVal::from("VERTEX_UVS"),
                ShaderDefVal::from("VERTEX_TANGENTS"),
                ShaderDefVal::from("STANDARD_MATERIAL_NORMAL_MAP"),
            ]
        };

        // 1. Forward WebGL2 (!BINDLESS) pbr_ext.wgsl
        let webgl2_wgsl = (*cache
            .get(1, main_id, &common_defs())
            .expect("pbr_ext.wgsl WebGL2 forward compile"))
        .clone();
        assert!(webgl2_wgsl.contains("apply_video_fusion_slot"));
        assert!(webgl2_wgsl.contains("vf_extra_view_projs"));
        assert!(webgl2_wgsl.contains("sss_sun_dir"));
        assert!(webgl2_wgsl.contains("uv_rect.z <= 0.0 || uv_rect.w <= 0.0"));

        // 2. Forward WebGPU (BINDLESS) pbr_ext.wgsl
        let mut webgpu_defs = common_defs();
        webgpu_defs.push(ShaderDefVal::from("BINDLESS"));
        let webgpu_wgsl = (*cache
            .get(2, main_id, &webgpu_defs)
            .expect("pbr_ext.wgsl WebGPU BINDLESS compile"))
        .clone();
        assert!(webgpu_wgsl.contains("vf_uv_rects"));

        // 3. Deferred (PREPASS_PIPELINE + BINDLESS) pbr_ext.wgsl
        let mut deferred_defs = webgpu_defs.clone();
        deferred_defs.push(ShaderDefVal::from("PREPASS_PIPELINE"));
        let deferred_wgsl = (*cache
            .get(3, main_id, &deferred_defs)
            .expect("pbr_ext.wgsl deferred compile"))
        .clone();
        assert!(deferred_wgsl.contains("deferred_output"));

        // 4. Prepass WebGL2 (!BINDLESS + PREPASS_FRAGMENT + MOTION_VECTOR_PREPASS + NORMAL_PREPASS + MAY_DISCARD)
        let mut prepass_webgl2_defs = common_defs();
        prepass_webgl2_defs.push(ShaderDefVal::from("PREPASS_FRAGMENT"));
        prepass_webgl2_defs.push(ShaderDefVal::from("MOTION_VECTOR_PREPASS"));
        prepass_webgl2_defs.push(ShaderDefVal::from("NORMAL_PREPASS"));
        prepass_webgl2_defs.push(ShaderDefVal::from("MAY_DISCARD"));
        let prepass_webgl2 = (*cache
            .get(4, prepass_id, &prepass_webgl2_defs)
            .expect("pbr_ext_prepass.wesl WebGL2 motion-vector prepass compile"))
        .clone();
        assert!(prepass_webgl2.contains("pbr_ext.motion_and_extra.x > 0.5"));
        assert!(prepass_webgl2.contains("previous_world_position"));

        // 5. Prepass WebGPU (BINDLESS + PREPASS_FRAGMENT + MOTION_VECTOR_PREPASS + MAY_DISCARD)
        let mut prepass_webgpu_defs = prepass_webgl2_defs;
        prepass_webgpu_defs.push(ShaderDefVal::from("BINDLESS"));
        let prepass_webgpu = (*cache
            .get(5, prepass_id, &prepass_webgpu_defs)
            .expect("pbr_ext_prepass.wesl WebGPU BINDLESS motion-vector prepass compile"))
        .clone();
        assert!(prepass_webgpu.contains("calculate_motion_vector"));

        // 6. Depth-only prepass (!PREPASS_FRAGMENT + MAY_DISCARD)
        let mut depth_only_defs = common_defs();
        depth_only_defs.push(ShaderDefVal::from("MAY_DISCARD"));
        let depth_only = (*cache
            .get(6, prepass_id, &depth_only_defs)
            .expect("pbr_ext_prepass.wesl depth-only prepass compile"))
        .clone();
        assert!(depth_only.contains("prepass_alpha_discard_pbr_ext"));
    }
}
