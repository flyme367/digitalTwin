//! Unified M2.3 Sky, Sun/CSM, IBL, Volumetric Clouds, Fog, Atmosphere, Weather & Birds subsystem.

pub mod atmosphere_fog;
pub mod hdr_loader;
pub mod panorama_sky;
pub mod sky_ibl;
pub mod sun_shadows;
pub mod weather_birds;

#[cfg(feature = "webgpu")]
use bevy::light::atmosphere::ScatteringMedium;
use bevy::{
    asset::load_internal_asset,
    core_pipeline::{Core3dSystems, FullscreenShader, schedule::Core3d},
    ecs::{query::QueryFilter, system::SystemParam},
    light::DirectionalLightShadowMap,
    post_process::bloom::bloom,
    prelude::*,
    render::{
        GpuResourceAppExt, Render, RenderApp, RenderStartup, RenderSystems,
        camera::ExtractedCamera,
        extract_component::{
            ComponentUniforms, DynamicUniformIndex, ExtractComponentPlugin, UniformComponentPlugin,
        },
        render_asset::RenderAssets,
        render_resource::{
            BindGroupEntries, BindGroupLayoutDescriptor, BindGroupLayoutEntries,
            CachedRenderPipelineId, ColorTargetState, ColorWrites, FilterMode, FragmentState,
            LoadOp, MipmapFilterMode, Operations, PipelineCache, RenderPassColorAttachment,
            RenderPassDescriptor, RenderPipelineDescriptor, Sampler, SamplerBindingType,
            SamplerDescriptor, ShaderStages, SpecializedRenderPipeline, SpecializedRenderPipelines,
            StoreOp, TextureFormat, TextureSampleType,
            binding_types::{sampler, texture_2d, texture_2d_multisampled, uniform_buffer},
        },
        renderer::{RenderContext, RenderDevice, ViewQuery},
        texture::{FallbackImage, GpuImage},
        view::{
            ExtractedView, ViewDepthStencilTexture, ViewTarget, ViewUniform, ViewUniformOffset,
            ViewUniforms,
        },
    },
    shader::Shader,
};
use digitaltwin_scene::{TwinExposureMode, TwinSkySettings};

use crate::postfx::{DepthSamplingMode, Light3dRuntimeState, PostFxHdrPassSet, SceneRuntimeClock};

pub use atmosphere_fog::{
    AtmosphereRuntimeState, EnvSkyRenderSettings, EnvSkyUniform, LocalizedCloudMaterial,
    LocalizedCloudUniform, SlotAtmosphereEntity, SlotFogVolumeEntity,
    build_env_sky_render_settings, compute_distance_fog, resolve_volumetric_fog_params,
    sync_atmosphere_and_fog, sync_room_sky_culling,
};
pub use hdr_loader::{
    DecodedHdrEquirect, HdrCubemapBundle, HdrCubemapRegistry, HdrParseError,
    build_cubemap_images_from_equirect, build_gradient_cubemap_bundle, f32_to_f16, is_hdr_asset,
    parse_radiance_hdr,
};
pub use panorama_sky::{
    DEFAULT_PANORAMA_PICK_DISTANCE_M, ExtractedPanoramaConfig, PanoramaCubemapCache,
    PanoramaMediaKind, PanoramaTextureMode, ResolvedPanoramaSky, compute_dome_offset_quat,
    compute_panorama_dome_rotation, extract_panorama_config, has_active_panorama_node,
    is_dds_asset, parse_dds_to_cubemap_images, resolve_pickable_panorama_node,
};
pub use sky_ibl::{
    ProceduralSkyDome, ProceduralSkyMaterial, ProceduralSkyUniform, SKY_CLOUDS_SHADER_HANDLE,
    SkyIblRuntimeState, SlotSkyStatus, compute_moon_direction, resolve_hdr_urls, sync_sky_and_ibl,
};
pub use sun_shadows::{
    FrustumCulledShadowCaster, SceneShadowBounds, SlotSunStatus, SunShadowRuntimeState,
    SunShadowSyncInput, resolve_cascade_count, resolve_shadow_biases,
    resolve_shadow_bounds_adaptive, resolve_shadow_distance, resolve_shadow_map_resolution,
    sync_shadow_caster_frustum_culling, sync_sun_and_shadows,
};
pub use weather_birds::{
    BirdAgentEntity, SlotSurfaceModifiers, WEATHER_SHADER_HANDLE, WeatherParticleEntity,
    WeatherPrecipitationMaterial, WeatherRuntimeState, WeatherUniform, normalize_precip_intensity,
    sync_weather_and_birds,
};

/// Installs M2.3 sky/IBL, atmosphere, fog, volumetric clouds, god rays, weather, and boid plugins.
pub struct EnvAtmospherePlugin;

impl Plugin for EnvAtmospherePlugin {
    fn build(&self, app: &mut App) {
        load_internal_asset!(
            app,
            SKY_CLOUDS_SHADER_HANDLE,
            "sky_clouds.wgsl",
            Shader::from_wesl
        );
        load_internal_asset!(
            app,
            WEATHER_SHADER_HANDLE,
            "weather.wgsl",
            Shader::from_wesl
        );

        app.init_resource::<HdrCubemapRegistry>()
            .init_resource::<PanoramaCubemapCache>()
            .init_resource::<SunShadowRuntimeState>()
            .init_resource::<SkyIblRuntimeState>()
            .init_resource::<AtmosphereRuntimeState>()
            .init_resource::<WeatherRuntimeState>()
            .init_resource::<DirectionalLightShadowMap>()
            .add_plugins((
                MaterialPlugin::<ProceduralSkyMaterial>::default(),
                MaterialPlugin::<LocalizedCloudMaterial>::default(),
                MaterialPlugin::<WeatherPrecipitationMaterial>::default(),
                ExtractComponentPlugin::<EnvSkyRenderSettings>::default(),
                UniformComponentPlugin::<EnvSkyUniform>::default(),
            ))
            .add_systems(
                PostUpdate,
                (sync_room_sky_culling, sync_shadow_caster_frustum_culling),
            );

        let Some(render_app) = app.get_sub_app_mut(RenderApp) else {
            return;
        };

        render_app
            .init_gpu_resource::<SpecializedRenderPipelines<EnvSkyPipeline>>()
            .add_systems(RenderStartup, init_env_sky_pipeline)
            .add_systems(
                Render,
                prepare_env_sky_pipelines.in_set(RenderSystems::Prepare),
            )
            .add_systems(
                Core3d,
                env_sky_overlay_pass
                    .after(PostFxHdrPassSet)
                    .before(bloom)
                    .in_set(Core3dSystems::PostProcess),
            );
    }
}

/// Inputs passed into [`sync_slot_env`] once per slot per frame.
pub struct SlotEnvSyncInput<'a> {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Active sky configuration.
    pub sky: &'a TwinSkySettings,
    /// Optional active v2 `TwinSceneDocument` (used to resolve `TwinNodeKind::Panorama` skies).
    pub twin_doc: Option<&'a digitaltwin_scene::TwinSceneDocument>,
    /// Active post-process exposure mode (`Manual` vs `BasicAuto` / `HistogramAuto`).
    pub exposure_mode: TwinExposureMode,
    /// True when a 3D viewport is active for this slot.
    pub active_3d: bool,
    /// True when rendering inside an embedded `SceneView::Board` sub-viewport.
    pub is_embedded_viewport: bool,
    /// True when the slot contains an active volumetric `SpotLight` / `PointLight`.
    pub has_volumetric_light: bool,
    /// True when the camera is inside a `room-sky-culling` volume.
    pub sky_culled: bool,
    /// True when `quality.disable_prepass` is enabled.
    pub disable_prepass: bool,
    /// True when MSAA is disabled (`Msaa::Off`).
    pub msaa_off: bool,
    /// Camera entity (`Camera3d`).
    pub cam_entity: Entity,
    /// Camera world position.
    pub cam_pos: Vec3,
    /// Camera forward world direction.
    pub cam_forward: Vec3,
    /// Camera far clip distance.
    pub cam_far: f32,
    /// Key directional light entity (`lights[0]`).
    pub key_light: Option<Entity>,
    /// Rim directional light entity (`lights[1]`).
    pub rim_light: Option<Entity>,
    /// Optional cloud density map handle.
    pub cloud_map_image: Handle<Image>,
    /// Optional binary/RGBA asset hub for browser-decoded sky textures and videos.
    pub binary_hub: Option<&'a crate::BinaryAssetHub>,
    /// Frame delta time in seconds.
    pub dt_sec: f32,
    /// Continuous elapsed time in seconds.
    pub time_sec: f32,
}

type DomeQueryData = (
    Entity,
    &'static ProceduralSkyDome,
    &'static mut Transform,
    &'static MeshMaterial3d<ProceduralSkyMaterial>,
);

type DomeQueryFilter = (
    Without<Camera3d>,
    Without<WeatherParticleEntity>,
    Without<BirdAgentEntity>,
    Without<DirectionalLight>,
);

type BirdQueryData = (Entity, &'static BirdAgentEntity, &'static mut Transform);

type BirdQueryFilter = (
    Without<Camera3d>,
    Without<ProceduralSkyDome>,
    Without<WeatherParticleEntity>,
    Without<DirectionalLight>,
);

/// Grouped ECS resources and queries required by [`sync_slot_env`].
#[derive(SystemParam)]
pub struct EnvSyncParams<'w, 's> {
    /// Cubemap `.hdr`/`.dds` cache.
    pub hdr_registry: ResMut<'w, HdrCubemapRegistry>,
    /// Panoramic sky cubemap & video cache.
    pub panorama_cache: ResMut<'w, PanoramaCubemapCache>,
    /// Sun/shadow runtime status.
    pub sun_state: ResMut<'w, SunShadowRuntimeState>,
    /// Sky/IBL runtime status.
    pub sky_state: ResMut<'w, SkyIblRuntimeState>,
    /// Atmosphere runtime cache.
    pub atmo_state: ResMut<'w, AtmosphereRuntimeState>,
    /// Weather & bird flock state.
    pub weather_state: ResMut<'w, WeatherRuntimeState>,
    /// Global shadow map resolution.
    pub shadow_map: ResMut<'w, DirectionalLightShadowMap>,
    /// Procedural sky dome query.
    pub dome_query: Query<'w, 's, DomeQueryData, DomeQueryFilter>,
    /// WebGPU atmosphere entity query.
    pub atmo_query: Query<'w, 's, (Entity, &'static SlotAtmosphereEntity)>,
    /// WebGPU volumetric fog volume query.
    pub fog_vol_query: Query<'w, 's, (Entity, &'static SlotFogVolumeEntity)>,
    /// Weather precipitation entity query.
    pub precip_query: Query<
        'w,
        's,
        (
            Entity,
            &'static WeatherParticleEntity,
            &'static MeshMaterial3d<WeatherPrecipitationMaterial>,
        ),
    >,
    /// Bird agent entity query.
    pub bird_query: Query<'w, 's, BirdQueryData, BirdQueryFilter>,
    /// Procedural sky material assets.
    pub sky_materials: ResMut<'w, Assets<ProceduralSkyMaterial>>,
    /// Localized volumetric cloud material assets.
    pub local_cloud_materials: ResMut<'w, Assets<LocalizedCloudMaterial>>,
    /// Weather precipitation material assets.
    pub precip_materials: ResMut<'w, Assets<WeatherPrecipitationMaterial>>,
    #[cfg(feature = "webgpu")]
    /// Scattering medium assets for WebGPU `Atmosphere`.
    pub scattering_media: ResMut<'w, Assets<ScatteringMedium>>,
}

/// Synchronizes all M2.3 environment subsystems (weather/birds, sky/IBL, atmosphere/fog/clouds,
/// and sun/CSM/contact-shadows) for a single canvas slot.
#[allow(clippy::too_many_arguments)]
pub fn sync_slot_env<F: QueryFilter>(
    input: SlotEnvSyncInput<'_>,
    clock: &SceneRuntimeClock,
    light3d: &Light3dRuntimeState,
    ambient_light: &mut GlobalAmbientLight,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    std_materials: &mut Assets<StandardMaterial>,
    images: &mut Assets<Image>,
    dir_lights: &mut Query<(&mut DirectionalLight, &mut Transform), F>,
    env: &mut EnvSyncParams<'_, '_>,
) {
    let light3d_active = light3d.is_active(input.slot);
    let is_webgpu = cfg!(any(feature = "webgpu", not(target_arch = "wasm32")));

    // 1. Weather simulation & Boid bird flock.
    let weather_mods = sync_weather_and_birds(
        input.slot,
        input.active_3d,
        input.sky,
        light3d_active,
        input.dt_sec,
        &mut env.weather_state,
        commands,
        meshes,
        std_materials,
        &mut env.precip_materials,
        &mut env.precip_query,
        &mut env.bird_query,
    );

    let can_read_depth = !input.disable_prepass && (is_webgpu || input.msaa_off);
    let depth_mode = if !can_read_depth {
        DepthSamplingMode::None
    } else if input.msaa_off {
        DepthSamplingMode::SingleSample
    } else {
        DepthSamplingMode::Multisampled
    };

    let active_panorama = if input.active_3d && !light3d_active && !input.sky_culled {
        input.twin_doc.and_then(|doc| {
            env.panorama_cache.resolve_for_document(
                doc,
                input.cam_pos,
                input.cam_forward,
                input.binary_hub,
                &env.hdr_registry,
                images,
            )
        })
    } else {
        None
    };
    let has_panorama_sky = active_panorama.is_some();
    let static_sky_fallback = if !has_panorama_sky
        && input.active_3d
        && !light3d_active
        && input.sky.sky_type == digitaltwin_scene::TwinSkyType::Static
    {
        env.panorama_cache.resolve_static_sky_fallback(
            input.sky.sky_texture_type.as_deref(),
            input.sky.hdri_url.as_deref(),
            &input.sky.sky_textures_cluster,
            input.sky.sky_color.as_deref(),
            input.sky.sky_map_intensity,
            input.binary_hub,
            &env.hdr_registry,
            images,
        )
    } else {
        None
    };

    let native_atmosphere_will_run = input.active_3d
        && is_webgpu
        && !input.disable_prepass
        && !light3d_active
        && !has_panorama_sky
        && input.sky.sky_type == digitaltwin_scene::TwinSkyType::Dynamic;

    // 2. Sky, HDRI Skybox, EnvironmentMapLight, GlobalAmbientLight & ProceduralSkyDome.
    let sky_status = sync_sky_and_ibl(
        sky_ibl::SkyIblSyncInput {
            slot: input.slot,
            sky: input.sky,
            exposure_mode: input.exposure_mode,
            active_3d: input.active_3d,
            light3d_active,
            native_atmosphere_active: native_atmosphere_will_run,
            cam_entity: input.cam_entity,
            cam_pos: input.cam_pos,
            cam_far: input.cam_far,
            lightning_flash: weather_mods.lightning_flash,
            active_panorama,
            static_sky_fallback,
        },
        clock,
        &mut env.hdr_registry,
        &mut env.sky_state,
        ambient_light,
        commands,
        meshes,
        images,
        &mut env.sky_materials,
        &mut env.dome_query,
    );

    // 3. Atmosphere, Dual Height Fog, VolumetricFog & Volumetric Cloud / God-Ray Overlay.
    let atmosphere_active = sync_atmosphere_and_fog(
        atmosphere_fog::AtmosphereFogSyncInput {
            slot: input.slot,
            sky: input.sky,
            exposure_mode: input.exposure_mode,
            active_3d: input.active_3d,
            is_embedded_viewport: input.is_embedded_viewport,
            has_volumetric_light: input.has_volumetric_light,
            sky_culled: input.sky_culled,
            disable_prepass: input.disable_prepass,
            light3d_active,
            has_hdri_ibl: sky_status.has_hdri_ibl,
            has_panorama_sky,
            depth_mode,
            cloud_map_image: input.cloud_map_image,
            cam_entity: input.cam_entity,
            cam_pos: input.cam_pos,
            key_light: input.key_light,
            weather: weather_mods,
            time_sec: input.time_sec,
        },
        clock,
        &mut env.atmo_state,
        commands,
        &env.atmo_query,
        &env.fog_vol_query,
        #[cfg(feature = "webgpu")]
        &mut env.scattering_media,
        &mut env.local_cloud_materials,
    );

    // Compute world-space geometry bounds from active `twin_doc` nodes for adaptive shadow fitting (`DEF-TWIN-08`).
    let scene_bounds = input.twin_doc.and_then(|doc| {
        let mut min_v = Vec3::splat(f32::INFINITY);
        let mut max_v = Vec3::splat(f32::NEG_INFINITY);
        let mut count = 0_usize;
        for node in &doc.nodes {
            if !node.visible {
                continue;
            }
            let p = Vec3::from_array(node.position);
            if !p.is_finite() {
                continue;
            }
            let s = Vec3::from_array(node.scale)
                .abs()
                .clamp(Vec3::splat(0.5), Vec3::splat(500.0));
            min_v = min_v.min(p - s);
            max_v = max_v.max(p + s);
            count += 1;
        }
        if count > 0 && min_v.is_finite() && max_v.is_finite() {
            Some(sun_shadows::SceneShadowBounds {
                center: (min_v + max_v) * 0.5,
                half_extents: ((max_v - min_v) * 0.5).max(Vec3::splat(5.0)),
            })
        } else {
            None
        }
    });

    // 4. Sun, Cascaded/Standard Shadows (E1), Fill Light, ContactShadows & VolumetricLight.
    sync_sun_and_shadows(
        sun_shadows::SunShadowSyncInput {
            slot: input.slot,
            sky: input.sky,
            exposure_mode: input.exposure_mode,
            active_3d: input.active_3d,
            is_embedded_viewport: input.is_embedded_viewport,
            disable_prepass: input.disable_prepass,
            light3d_active,
            atmosphere_active,
            cam_entity: input.cam_entity,
            key_light: input.key_light,
            rim_light: input.rim_light,
            weather: weather_mods,
            cam_pos: input.cam_pos,
            scene_bounds,
        },
        clock,
        &mut env.sun_state,
        &mut env.shadow_map,
        ambient_light,
        commands,
        dir_lights,
    );
}

#[derive(Resource)]
struct EnvSkyPipeline {
    layout_no_depth: BindGroupLayoutDescriptor,
    layout_depth_single: BindGroupLayoutDescriptor,
    layout_depth_msaa: BindGroupLayoutDescriptor,
    screen_sampler: Sampler,
    cloud_map_sampler: Sampler,
    fullscreen_shader: FullscreenShader,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct EnvSkyPipelineKey {
    target_format: TextureFormat,
    depth_mode: DepthSamplingMode,
}

impl SpecializedRenderPipeline for EnvSkyPipeline {
    type Key = EnvSkyPipelineKey;

    fn specialize(&self, key: Self::Key) -> RenderPipelineDescriptor {
        let mut shader_defs = vec!["ENV_POSTPROCESS_PASS".into()];
        let layout = match key.depth_mode {
            DepthSamplingMode::SingleSample => {
                shader_defs.push("HAS_DEPTH".into());
                shader_defs.push("DEPTH_SINGLE_SAMPLE".into());
                self.layout_depth_single.clone()
            }
            DepthSamplingMode::Multisampled => {
                shader_defs.push("HAS_DEPTH".into());
                shader_defs.push("DEPTH_MULTISAMPLED".into());
                self.layout_depth_msaa.clone()
            }
            DepthSamplingMode::None => self.layout_no_depth.clone(),
        };

        RenderPipelineDescriptor {
            label: Some("env_sky_overlay_pipeline".into()),
            layout: vec![layout],
            vertex: self.fullscreen_shader.to_vertex_state(),
            fragment: Some(FragmentState {
                shader: SKY_CLOUDS_SHADER_HANDLE,
                entry_point: Some("env_sky_pass".into()),
                shader_defs,
                targets: vec![Some(ColorTargetState {
                    format: key.target_format,
                    blend: None,
                    write_mask: ColorWrites::ALL,
                })],
                ..default()
            }),
            ..default()
        }
    }
}

fn init_env_sky_pipeline(
    mut commands: Commands,
    render_device: Res<RenderDevice>,
    fullscreen_shader: Res<FullscreenShader>,
) {
    let layout_no_depth = BindGroupLayoutDescriptor::new(
        "env_sky_no_depth_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<EnvSkyUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
            ),
        ),
    );

    let layout_depth_single = BindGroupLayoutDescriptor::new(
        "env_sky_depth_single_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<EnvSkyUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                texture_2d(TextureSampleType::Float { filterable: false }),
            ),
        ),
    );

    let layout_depth_msaa = BindGroupLayoutDescriptor::new(
        "env_sky_depth_msaa_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<EnvSkyUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                texture_2d_multisampled(TextureSampleType::Float { filterable: false }),
            ),
        ),
    );

    let screen_sampler = render_device.create_sampler(&SamplerDescriptor {
        label: Some("env_sky_screen_sampler"),
        mag_filter: FilterMode::Linear,
        min_filter: FilterMode::Linear,
        mipmap_filter: MipmapFilterMode::Linear,
        ..default()
    });
    let cloud_map_sampler = render_device.create_sampler(&SamplerDescriptor {
        label: Some("env_sky_cloud_map_sampler"),
        mag_filter: FilterMode::Linear,
        min_filter: FilterMode::Linear,
        mipmap_filter: MipmapFilterMode::Linear,
        ..default()
    });

    commands.insert_resource(EnvSkyPipeline {
        layout_no_depth,
        layout_depth_single,
        layout_depth_msaa,
        screen_sampler,
        cloud_map_sampler,
        fullscreen_shader: fullscreen_shader.clone(),
    });
}

#[derive(Component)]
struct ViewEnvSkyPipeline {
    pipeline: CachedRenderPipelineId,
    depth_mode: DepthSamplingMode,
}

fn prepare_env_sky_pipelines(
    mut commands: Commands,
    pipeline_cache: Res<PipelineCache>,
    mut pipelines: ResMut<SpecializedRenderPipelines<EnvSkyPipeline>>,
    env_pipeline: Res<EnvSkyPipeline>,
    views: Query<(Entity, &ExtractedView, &EnvSkyRenderSettings, Option<&Msaa>), With<ViewTarget>>,
) {
    let is_webgl2 = cfg!(all(feature = "webgl2", not(feature = "webgpu")));
    for (entity, view, settings, msaa) in &views {
        let safe_depth_mode = if is_webgl2 && msaa.is_some_and(|m| *m != Msaa::Off) {
            DepthSamplingMode::None
        } else {
            settings.depth_mode
        };
        let pipeline = pipelines.specialize(
            &pipeline_cache,
            &env_pipeline,
            EnvSkyPipelineKey {
                target_format: view.target_format,
                depth_mode: safe_depth_mode,
            },
        );
        commands.entity(entity).insert(ViewEnvSkyPipeline {
            pipeline,
            depth_mode: safe_depth_mode,
        });
    }
}

type EnvOverlayViewQueryData = (
    &'static ExtractedCamera,
    &'static ViewUniformOffset,
    &'static ViewTarget,
    &'static ViewEnvSkyPipeline,
    &'static EnvSkyRenderSettings,
    &'static DynamicUniformIndex<EnvSkyUniform>,
    Option<&'static ViewDepthStencilTexture>,
);

#[allow(clippy::too_many_arguments)]
fn env_sky_overlay_pass(
    view: ViewQuery<EnvOverlayViewQueryData>,
    pipeline_cache: Res<PipelineCache>,
    env_pipeline: Res<EnvSkyPipeline>,
    view_uniforms: Res<ViewUniforms>,
    env_uniforms: Res<ComponentUniforms<EnvSkyUniform>>,
    gpu_images: Res<RenderAssets<GpuImage>>,
    fallback_image: Res<FallbackImage>,
    mut ctx: RenderContext,
) {
    let (
        camera,
        view_uniform_offset,
        target,
        view_pipeline,
        settings,
        env_uniform_index,
        depth_tex,
    ) = view.into_inner();

    let active = settings.uniform.cloud_params.x > 0.5
        || settings.uniform.god_ray_params.x > 0.5
        || settings.uniform.god_ray_params.w > 0.005;
    if !active {
        return;
    }
    if let Some(viewport) = &camera.viewport
        && (viewport.physical_size.x == 0 || viewport.physical_size.y == 0)
    {
        return;
    }

    let Some(pipeline) = pipeline_cache.get_render_pipeline(view_pipeline.pipeline) else {
        return;
    };
    let Some(view_binding) = view_uniforms.uniforms.binding() else {
        return;
    };
    let Some(env_binding) = env_uniforms.uniforms().binding() else {
        return;
    };

    let post_process = target.post_process_write();
    let cloud_map_gpu = gpu_images
        .get(&settings.cloud_map_image)
        .unwrap_or(&fallback_image.d2);

    let depth_only_view = match view_pipeline.depth_mode {
        DepthSamplingMode::None => None,
        DepthSamplingMode::SingleSample | DepthSamplingMode::Multisampled => {
            depth_tex.and_then(|d| d.attachment.depth_stencil_views().depth_only_view())
        }
    };

    let bind_group = match (view_pipeline.depth_mode, depth_only_view) {
        (DepthSamplingMode::SingleSample, Some(depth_view)) => {
            ctx.render_device().create_bind_group(
                Some("env_sky_depth_single_bg"),
                &pipeline_cache.get_bind_group_layout(&env_pipeline.layout_depth_single),
                &BindGroupEntries::sequential((
                    view_binding,
                    post_process.source,
                    &env_pipeline.screen_sampler,
                    env_binding,
                    &cloud_map_gpu.texture_view,
                    &env_pipeline.cloud_map_sampler,
                    depth_view,
                )),
            )
        }
        (DepthSamplingMode::Multisampled, Some(depth_view)) => {
            ctx.render_device().create_bind_group(
                Some("env_sky_depth_msaa_bg"),
                &pipeline_cache.get_bind_group_layout(&env_pipeline.layout_depth_msaa),
                &BindGroupEntries::sequential((
                    view_binding,
                    post_process.source,
                    &env_pipeline.screen_sampler,
                    env_binding,
                    &cloud_map_gpu.texture_view,
                    &env_pipeline.cloud_map_sampler,
                    depth_view,
                )),
            )
        }
        _ => ctx.render_device().create_bind_group(
            Some("env_sky_no_depth_bg"),
            &pipeline_cache.get_bind_group_layout(&env_pipeline.layout_no_depth),
            &BindGroupEntries::sequential((
                view_binding,
                post_process.source,
                &env_pipeline.screen_sampler,
                env_binding,
                &cloud_map_gpu.texture_view,
                &env_pipeline.cloud_map_sampler,
            )),
        ),
    };

    let pass_descriptor = RenderPassDescriptor {
        label: Some("env_sky_overlay_pass"),
        color_attachments: &[Some(RenderPassColorAttachment {
            view: post_process.destination,
            depth_slice: None,
            resolve_target: None,
            ops: Operations {
                load: LoadOp::Clear(Default::default()),
                store: StoreOp::Store,
            },
        })],
        depth_stencil_attachment: None,
        timestamp_writes: None,
        occlusion_query_set: None,
        multiview_mask: None,
    };

    let mut render_pass = ctx.command_encoder().begin_render_pass(&pass_descriptor);
    if let Some(viewport) = &camera.viewport {
        render_pass.set_viewport(
            viewport.physical_position.x as f32,
            viewport.physical_position.y as f32,
            viewport.physical_size.x as f32,
            viewport.physical_size.y as f32,
            viewport.depth.start,
            viewport.depth.end,
        );
        render_pass.set_scissor_rect(
            viewport.physical_position.x,
            viewport.physical_position.y,
            viewport.physical_size.x,
            viewport.physical_size.y,
        );
    }
    render_pass.set_pipeline(pipeline);
    render_pass.set_bind_group(
        0,
        &bind_group,
        &[view_uniform_offset.offset, env_uniform_index.index()],
    );
    render_pass.draw(0..3, 0..1);
}

#[cfg(test)]
mod tests {
    #[test]
    fn env_wesl_shaders_use_bevy_pbr_render_module_paths() {
        let sky_clouds = include_str!("sky_clouds.wgsl");
        let weather = include_str!("weather.wgsl");
        for (name, src) in [("sky_clouds.wgsl", sky_clouds), ("weather.wgsl", weather)] {
            for bad in [
                "bevy_pbr::forward_io",
                "bevy_pbr::mesh_view_bindings",
                "bevy_pbr::view_transformations",
            ] {
                assert!(
                    !src.contains(bad),
                    "{name} must use `bevy_pbr::render::*` instead of `{bad}` in Bevy 0.20.1"
                );
            }
        }
        assert!(sky_clouds.contains("bevy_pbr::render::forward_io::VertexOutput"));
        assert!(sky_clouds.contains("bevy_pbr::render::mesh_view_bindings::view"));
        assert!(weather.contains("bevy_pbr::render::mesh_view_bindings::view"));
        assert!(weather.contains("bevy_pbr::render::view_transformations::position_world_to_clip"));
    }

    #[test]
    fn env_overlay_pass_samples_full_viewport_color_after_hdr_upscale_and_mp_depth() {
        let sky_clouds = include_str!("sky_clouds.wgsl");
        let env_mod = include_str!("mod.rs");
        assert!(
            env_mod.contains(".after(PostFxHdrPassSet)") && env_mod.contains(".before(bloom)"),
            "env_sky_overlay_pass must run after PostFxHdrPassSet and before bloom"
        );
        // Simulate MainPassResolutionOverride (0.5 scale on 1280x720 -> 640x360)
        // for a pixel at the bottom-right corner of view.viewport (1279.5, 719.5).
        let tex_w = 1280.0_f32;
        let tex_h = 720.0_f32;
        let vp_origin = [0.0_f32, 0.0_f32];
        let vp_size = [1280.0_f32, 720.0_f32];
        let mp_origin = [0.0_f32, 0.0_f32];
        let mp_size = [640.0_f32, 360.0_f32];
        let frag_xy = [1279.5_f32, 719.5_f32];

        let vp_uv_x = ((frag_xy[0] - vp_origin[0]) / vp_size[0]).clamp(0.0, 1.0);
        let vp_uv_y = ((frag_xy[1] - vp_origin[1]) / vp_size[1]).clamp(0.0, 1.0);
        // Post-upscale color UV samples view.viewport (~1.0, ~1.0), NOT main_pass_viewport (~0.5, ~0.5).
        let color_u = frag_xy[0] / tex_w;
        let color_v = frag_xy[1] / tex_h;
        assert!(color_u > 0.99 && color_v > 0.99);
        // Depth texel still samples main_pass_viewport [0..640, 0..360].
        let depth_tx = (mp_origin[0] + vp_uv_x * mp_size[0]) as i32;
        let depth_ty = (mp_origin[1] + vp_uv_y * mp_size[1]) as i32;
        assert!((639..=640).contains(&depth_tx));
        assert!((359..=360).contains(&depth_ty));
        assert!(sky_clouds.contains("vp_uv_min"));
        assert!(sky_clouds.contains("vp_uv_max"));
    }
}
