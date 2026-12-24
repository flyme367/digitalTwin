//! Unified M2.2 post-processing, quality/PrePass, ENU origin, day/night cycle, and Light-3D subsystem.

pub mod backdrop_blur;
pub mod grading;
pub mod lut;
pub mod quality;

use bevy::{
    anti_alias::fxaa::fxaa,
    asset::{load_internal_asset, uuid_handle},
    camera::{Camera3d, MainPassResolutionOverride},
    core_pipeline::{Core3dSystems, FullscreenShader, schedule::Core3d, tonemapping::tonemapping},
    post_process::bloom::bloom,
    prelude::*,
    render::{
        Extract, ExtractSchedule, GpuResourceAppExt, Render, RenderApp, RenderStartup,
        RenderSystems,
        camera::ExtractedCamera,
        extract_component::{
            ComponentUniforms, DynamicUniformIndex, ExtractComponentPlugin, UniformComponentPlugin,
        },
        render_asset::RenderAssets,
        render_resource::{
            BindGroup, BindGroupEntries, BindGroupLayoutDescriptor, BindGroupLayoutEntries,
            BufferId, CachedRenderPipelineId, ColorTargetState, ColorWrites, FilterMode,
            FragmentState, LoadOp, MipmapFilterMode, Operations, PipelineCache,
            RenderPassColorAttachment, RenderPassDescriptor, RenderPipelineDescriptor, Sampler,
            SamplerBindingType, SamplerDescriptor, ShaderStages, SpecializedRenderPipeline,
            SpecializedRenderPipelines, StoreOp, TextureFormat, TextureSampleType, TextureViewId,
            binding_types::{
                sampler, texture_2d, texture_2d_multisampled, texture_3d, uniform_buffer,
            },
        },
        renderer::{RenderContext, RenderDevice, ViewQuery},
        sync_world::RenderEntity,
        texture::{FallbackImage, GpuImage},
        view::{
            ExtractedView, ViewDepthStencilTexture, ViewTarget, ViewUniform, ViewUniformOffset,
            ViewUniforms,
        },
    },
    shader::Shader,
};

pub use backdrop_blur::{
    BackdropBlurRect, BackdropBlurUniform, ForeboardBackdropBlurSettings, MAX_BACKDROP_BLUR_RECTS,
    resolve_foreboard_backdrop_blur,
};
pub use grading::{
    CameraPostFxSyncInput, PostFxRenderSettings, PostFxUniform, build_postfx_render_settings,
    estimate_scene_luminance_ev100, is_projection_perspective, resolve_exposure_profile,
    step_auto_exposure_adaptation, sync_camera_postfx_and_quality, sync_heat_distortion_masks,
};
pub use lut::{
    BinaryLutRegistry, LutFormat, LutParseError, build_identity_lut_image, detect_lut_format,
    parse_3dl_lut, parse_cube_lut, parse_lut_to_image,
};
pub use quality::{
    AutoExposureTracker, BackendCapabilities, DEFAULT_LIGHT3D_CACHE_BUDGET_BYTES,
    DepthSamplingMode, LIGHT3D_LOW_FPS_HYSTERESIS_FRAMES, Light3dEvalContext, Light3dRuntimeState,
    PrepassRuntimeState, ResolvedQualityProfile, SceneRuntimeClock, SlotPrepassStatus,
    SolarLightingSample, clamp_msaa_samples, compute_auto_exposure_lighting_scale,
    compute_solar_lighting, compute_true_sun_direction, effective_plot_scale, enu_offset_vec3,
    has_active_local_lights, has_ssr_capable_material, is_light3d_plotting_or_helper_node,
    is_mobile_browser_ua, is_night_hour, is_origin_compared_node, matches_city_origin,
    normalize_hour, normalize_light3d_cache_budget_bytes, normalize_light3d_min_gpu_score,
    parse_hex_color, resolve_node_enu_position, resolve_node_enu_position_with_precision,
    resolve_quality_profile, resolve_quality_profile_with_screen, resolve_resolution_override,
    resolve_resolution_override_for_mode, resolve_world_origin_llh, should_cull_node_for_light3d,
    solar_elevation_rad,
};

const POSTFX_SHADER_HANDLE: Handle<Shader> = uuid_handle!("9f4a8e41-2b74-41d8-a6b2-292b28b92f01");

/// Render-world system set wrapping `postfx_hdr_pass` so M2.3 sky/cloud passes order cleanly before it.
#[derive(SystemSet, Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PostFxHdrPassSet;

/// Installs M2.2 post-processing, 3D LUT registry, day/night clock, Light-3D, PrePass,
/// `MainPassResolutionOverride` extraction, and analytic E2 `Exposure` synchronization.
pub struct PostFxPlugin;

impl Plugin for PostFxPlugin {
    fn build(&self, app: &mut App) {
        load_internal_asset!(app, POSTFX_SHADER_HANDLE, "postfx.wgsl", Shader::from_wesl);
        load_internal_asset!(
            app,
            backdrop_blur::BACKDROP_BLUR_SHADER_HANDLE,
            "backdrop_blur.wgsl",
            Shader::from_wesl
        );
        backdrop_blur::register_backdrop_blur_plugin(app);
        #[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
        {
            if let Some(embedded) = app
                .world()
                .get_resource::<bevy::asset::io::embedded::EmbeddedAssetRegistry>()
            {
                let asset_path = std::path::Path::new("bevy_pbr/ssr.wesl");
                embedded.insert_asset(
                    std::path::PathBuf::from(file!()).with_file_name("ssr_override.wesl"),
                    asset_path,
                    include_bytes!("ssr_override.wesl").as_slice(),
                );
            }
            if let Some(asset_server) = app.world().get_resource::<AssetServer>() {
                asset_server.reload("embedded://bevy_pbr/ssr.wesl");
            }
        }

        let registry = {
            let mut images = app.world_mut().resource_mut::<Assets<Image>>();
            BinaryLutRegistry::with_images(&mut images)
        };
        app.insert_resource(registry)
            .init_resource::<SceneRuntimeClock>()
            .init_resource::<Light3dRuntimeState>()
            .init_resource::<PrepassRuntimeState>()
            .add_plugins((
                ExtractComponentPlugin::<PostFxRenderSettings>::default(),
                UniformComponentPlugin::<PostFxUniform>::default(),
            ))
            .add_systems(
                PostUpdate,
                sync_heat_distortion_masks.after(bevy::transform::TransformSystems::Propagate),
            );

        let has_ssr_plugin = {
            #[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
            {
                app.is_plugin_added::<bevy::pbr::ScreenSpaceReflectionsPlugin>()
            }
            #[cfg(not(any(feature = "webgpu", not(target_arch = "wasm32"))))]
            {
                false
            }
        };

        let Some(render_app) = app.get_sub_app_mut(RenderApp) else {
            return;
        };

        render_app
            .init_gpu_resource::<SpecializedRenderPipelines<PostFxPipeline>>()
            .add_systems(ExtractSchedule, extract_main_pass_resolution_override)
            .add_systems(RenderStartup, init_postfx_pipeline)
            .add_systems(
                Render,
                (
                    prepare_postfx_pipelines.in_set(RenderSystems::Prepare),
                    prepare_postfx_bind_groups.in_set(RenderSystems::PrepareBindGroups),
                ),
            )
            .add_systems(
                Core3d,
                (
                    postfx_hdr_pass
                        .in_set(PostFxHdrPassSet)
                        .before(bloom)
                        .in_set(Core3dSystems::PostProcess),
                    postfx_grading_pass
                        .after(tonemapping)
                        .before(fxaa)
                        .in_set(Core3dSystems::PostProcess),
                ),
            );

        #[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
        if has_ssr_plugin {
            render_app.add_systems(
                Render,
                patch_ssr_pipeline_with_distance_fog
                    .in_set(RenderSystems::Prepare)
                    .after(bevy::pbr::prepare_ssr_pipelines),
            );
        }
        #[cfg(not(any(feature = "webgpu", not(target_arch = "wasm32"))))]
        let _ = has_ssr_plugin;
    }
}

/// Bevy 0.20's `ScreenSpaceReflectionsPipeline::specialize` binds the full `MeshViewLayout`
/// (which includes `@group(0) @binding(13) fog` when `DISTANCE_FOG` is enabled) but omits the
/// `DISTANCE_FOG` shader def. Clone-and-queue the specialized SSR pipeline with `DISTANCE_FOG`
/// enabled for fogged views so `ssr_override.wesl` can attenuate post-deferred indirect specular
/// by the active `DistanceFog` transmittance.
#[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
fn patch_ssr_pipeline_with_distance_fog(
    pipeline_cache: Res<PipelineCache>,
    view_key_cache: Res<bevy::pbr::ViewKeyCache>,
    mut patched_ids: Local<
        bevy::platform::collections::HashMap<CachedRenderPipelineId, CachedRenderPipelineId>,
    >,
    mut views: Query<(
        &ExtractedView,
        &mut bevy::pbr::ScreenSpaceReflectionsPipelineId,
    )>,
) {
    for (view, mut pid) in &mut views {
        let Some(view_key) = view_key_cache.get(&view.retained_view_entity) else {
            continue;
        };
        let layout_key = bevy::pbr::MeshPipelineViewLayoutKey::from(*view_key);
        if !layout_key.contains(bevy::pbr::MeshPipelineViewLayoutKey::DISTANCE_FOG) {
            continue;
        }
        if patched_ids.values().any(|&id| id == pid.0) {
            continue;
        }
        if let Some(&patched) = patched_ids.get(&pid.0) {
            if pipeline_cache.get_render_pipeline(patched).is_some() {
                pid.0 = patched;
            }
            continue;
        }
        // `get_render_pipeline_descriptor` panics until `PipelineCache::process_queue` has
        // moved the newly queued pipeline out of `new_pipelines` (`Queued` state).
        if matches!(
            pipeline_cache.get_render_pipeline_state(pid.0),
            bevy::render::render_resource::CachedPipelineState::Queued
        ) {
            continue;
        }
        let mut desc = pipeline_cache.get_render_pipeline_descriptor(pid.0).clone();
        if let Some(frag) = desc.fragment.as_mut()
            && !frag.shader_defs.iter().any(
                |d| matches!(d, bevy::shader::ShaderDefVal::Bool(k, true) if k == "DISTANCE_FOG"),
            )
        {
            frag.shader_defs.push("DISTANCE_FOG".into());
        }
        let patched = pipeline_cache.queue_render_pipeline(desc);
        patched_ids.insert(pid.0, patched);
        // Keep using the original compiled SSR pipeline until the `DISTANCE_FOG` clone is ready
        // (and fall back to it automatically if compilation fails) so indirect specular never drops.
        if pipeline_cache.get_render_pipeline(patched).is_some() {
            pid.0 = patched;
        }
    }
}

type ResolutionOverrideQuery<'w, 's> = Extract<
    'w,
    's,
    Query<
        'static,
        'static,
        (RenderEntity, Option<&'static MainPassResolutionOverride>),
        With<Camera3d>,
    >,
>;

/// Bevy's built-in `extract_cameras` does not extract `MainPassResolutionOverride`,
/// so we mirror it explicitly from the Main World `Camera3d` onto `RenderEntity`.
fn extract_main_pass_resolution_override(
    mut commands: Commands,
    cameras: ResolutionOverrideQuery<'_, '_>,
) {
    for (render_entity, res_override) in &cameras {
        if let Some(res) = res_override {
            commands
                .entity(render_entity)
                .insert(MainPassResolutionOverride(res.0));
        } else {
            commands
                .entity(render_entity)
                .remove::<MainPassResolutionOverride>();
        }
    }
}

#[derive(Resource)]
struct PostFxPipeline {
    layout_no_depth: BindGroupLayoutDescriptor,
    layout_depth_single: BindGroupLayoutDescriptor,
    layout_depth_msaa: BindGroupLayoutDescriptor,
    screen_sampler: Sampler,
    lut_sampler: Sampler,
    fullscreen_shader: FullscreenShader,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum PostFxStage {
    HdrPrepass,
    GradingPass,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct PostFxPipelineKey {
    stage: PostFxStage,
    target_format: TextureFormat,
    depth_mode: DepthSamplingMode,
}

impl SpecializedRenderPipeline for PostFxPipeline {
    type Key = PostFxPipelineKey;

    fn specialize(&self, key: Self::Key) -> RenderPipelineDescriptor {
        let mut shader_defs = Vec::new();
        let layout = match (key.stage, key.depth_mode) {
            (PostFxStage::HdrPrepass, DepthSamplingMode::SingleSample) => {
                shader_defs.push("HAS_DEPTH".into());
                shader_defs.push("DEPTH_SINGLE_SAMPLE".into());
                self.layout_depth_single.clone()
            }
            (PostFxStage::HdrPrepass, DepthSamplingMode::Multisampled) => {
                shader_defs.push("HAS_DEPTH".into());
                shader_defs.push("DEPTH_MULTISAMPLED".into());
                self.layout_depth_msaa.clone()
            }
            _ => self.layout_no_depth.clone(),
        };

        let entry_point = match key.stage {
            PostFxStage::HdrPrepass => "hdr_prepass",
            PostFxStage::GradingPass => "grading_pass",
        };

        RenderPipelineDescriptor {
            label: Some(match key.stage {
                PostFxStage::HdrPrepass => "postfx_hdr_prepass_pipeline".into(),
                PostFxStage::GradingPass => "postfx_grading_pass_pipeline".into(),
            }),
            layout: vec![layout],
            vertex: self.fullscreen_shader.to_vertex_state(),
            fragment: Some(FragmentState {
                shader: POSTFX_SHADER_HANDLE,
                entry_point: Some(entry_point.into()),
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

fn init_postfx_pipeline(
    mut commands: Commands,
    render_device: Res<RenderDevice>,
    fullscreen_shader: Res<FullscreenShader>,
) {
    let layout_no_depth = BindGroupLayoutDescriptor::new(
        "postfx_no_depth_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<PostFxUniform>(true),
                texture_3d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
            ),
        ),
    );

    let layout_depth_single = BindGroupLayoutDescriptor::new(
        "postfx_depth_single_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<PostFxUniform>(true),
                texture_3d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                texture_2d(TextureSampleType::Float { filterable: false }),
            ),
        ),
    );

    let layout_depth_msaa = BindGroupLayoutDescriptor::new(
        "postfx_depth_msaa_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<PostFxUniform>(true),
                texture_3d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                texture_2d_multisampled(TextureSampleType::Float { filterable: false }),
            ),
        ),
    );

    let screen_sampler = render_device.create_sampler(&SamplerDescriptor {
        label: Some("postfx_screen_sampler"),
        mag_filter: FilterMode::Linear,
        min_filter: FilterMode::Linear,
        mipmap_filter: MipmapFilterMode::Linear,
        ..default()
    });
    let lut_sampler = render_device.create_sampler(&SamplerDescriptor {
        label: Some("postfx_lut_sampler"),
        mag_filter: FilterMode::Linear,
        min_filter: FilterMode::Linear,
        mipmap_filter: MipmapFilterMode::Linear,
        ..default()
    });

    commands.insert_resource(PostFxPipeline {
        layout_no_depth,
        layout_depth_single,
        layout_depth_msaa,
        screen_sampler,
        lut_sampler,
        fullscreen_shader: fullscreen_shader.clone(),
    });
}

#[derive(Component)]
struct ViewPostFxPipelines {
    hdr_pipeline: CachedRenderPipelineId,
    grading_pipeline: CachedRenderPipelineId,
    hdr_depth_mode: DepthSamplingMode,
}

fn prepare_postfx_pipelines(
    mut commands: Commands,
    pipeline_cache: Res<PipelineCache>,
    mut pipelines: ResMut<SpecializedRenderPipelines<PostFxPipeline>>,
    postfx_pipeline: Res<PostFxPipeline>,
    views: Query<(Entity, &ExtractedView, &PostFxRenderSettings, Option<&Msaa>), With<ViewTarget>>,
) {
    let is_webgl2 = cfg!(all(feature = "webgl2", not(feature = "webgpu")));

    for (entity, view, settings, msaa) in &views {
        // WebGL2 safety: NEVER bind multisampled depth texture when Msaa != Off.
        let safe_depth_mode = if is_webgl2 && msaa.is_some_and(|m| *m != Msaa::Off) {
            DepthSamplingMode::None
        } else {
            settings.depth_mode
        };

        let hdr_pipeline = pipelines.specialize(
            &pipeline_cache,
            &postfx_pipeline,
            PostFxPipelineKey {
                stage: PostFxStage::HdrPrepass,
                target_format: view.target_format,
                depth_mode: safe_depth_mode,
            },
        );
        let grading_pipeline = pipelines.specialize(
            &pipeline_cache,
            &postfx_pipeline,
            PostFxPipelineKey {
                stage: PostFxStage::GradingPass,
                target_format: view.target_format,
                depth_mode: DepthSamplingMode::None,
            },
        );

        commands.entity(entity).insert(ViewPostFxPipelines {
            hdr_pipeline,
            grading_pipeline,
            hdr_depth_mode: safe_depth_mode,
        });
    }
}

#[derive(Component, Default)]
struct PostFxBindGroups {
    grading_a: Option<(BufferId, BufferId, TextureViewId, TextureViewId, BindGroup)>,
    grading_b: Option<(BufferId, BufferId, TextureViewId, TextureViewId, BindGroup)>,
}

type PostFxBindGroupFilter = (
    With<ViewTarget>,
    With<PostFxRenderSettings>,
    Without<PostFxBindGroups>,
);

fn prepare_postfx_bind_groups(mut commands: Commands, views: Query<Entity, PostFxBindGroupFilter>) {
    for entity in &views {
        commands.entity(entity).insert(PostFxBindGroups::default());
    }
}

type HdrPassViewQueryData = (
    &'static ExtractedCamera,
    &'static ViewUniformOffset,
    &'static ViewTarget,
    &'static ViewPostFxPipelines,
    &'static PostFxRenderSettings,
    &'static DynamicUniformIndex<PostFxUniform>,
    Option<&'static ViewDepthStencilTexture>,
    Option<&'static MainPassResolutionOverride>,
);

#[allow(clippy::too_many_arguments)]
fn postfx_hdr_pass(
    view: ViewQuery<HdrPassViewQueryData>,
    pipeline_cache: Res<PipelineCache>,
    postfx_pipeline: Res<PostFxPipeline>,
    view_uniforms: Res<ViewUniforms>,
    postfx_uniforms: Res<ComponentUniforms<PostFxUniform>>,
    gpu_images: Res<RenderAssets<GpuImage>>,
    fallback_image: Res<FallbackImage>,
    mut ctx: RenderContext,
) {
    let (
        camera,
        view_uniform_offset,
        target,
        pipelines,
        settings,
        postfx_uniform_index,
        depth_tex,
        resolution_override,
    ) = view.into_inner();

    if settings.uniform.flags.x <= 0.5 && resolution_override.is_none() {
        return;
    }
    if let Some(viewport) = &camera.viewport
        && (viewport.physical_size.x == 0 || viewport.physical_size.y == 0)
    {
        return;
    }

    let Some(pipeline) = pipeline_cache.get_render_pipeline(pipelines.hdr_pipeline) else {
        return;
    };
    let Some(view_binding) = view_uniforms.uniforms.binding() else {
        return;
    };
    let Some(fx_binding) = postfx_uniforms.uniforms().binding() else {
        return;
    };

    let post_process = target.post_process_write();
    let lut_gpu = gpu_images
        .get(&settings.lut_image)
        .unwrap_or(&fallback_image.d3);

    let depth_only_view = match pipelines.hdr_depth_mode {
        DepthSamplingMode::None => None,
        DepthSamplingMode::SingleSample | DepthSamplingMode::Multisampled => {
            depth_tex.and_then(|d| d.attachment.depth_stencil_views().depth_only_view())
        }
    };

    let bind_group = match (pipelines.hdr_depth_mode, depth_only_view) {
        (DepthSamplingMode::SingleSample, Some(depth_view)) => {
            ctx.render_device().create_bind_group(
                Some("postfx_hdr_depth_single_bg"),
                &pipeline_cache.get_bind_group_layout(&postfx_pipeline.layout_depth_single),
                &BindGroupEntries::sequential((
                    view_binding,
                    post_process.source,
                    &postfx_pipeline.screen_sampler,
                    fx_binding,
                    &lut_gpu.texture_view,
                    &postfx_pipeline.lut_sampler,
                    depth_view,
                )),
            )
        }
        (DepthSamplingMode::Multisampled, Some(depth_view)) => {
            ctx.render_device().create_bind_group(
                Some("postfx_hdr_depth_msaa_bg"),
                &pipeline_cache.get_bind_group_layout(&postfx_pipeline.layout_depth_msaa),
                &BindGroupEntries::sequential((
                    view_binding,
                    post_process.source,
                    &postfx_pipeline.screen_sampler,
                    fx_binding,
                    &lut_gpu.texture_view,
                    &postfx_pipeline.lut_sampler,
                    depth_view,
                )),
            )
        }
        _ => ctx.render_device().create_bind_group(
            Some("postfx_hdr_no_depth_bg"),
            &pipeline_cache.get_bind_group_layout(&postfx_pipeline.layout_no_depth),
            &BindGroupEntries::sequential((
                view_binding,
                post_process.source,
                &postfx_pipeline.screen_sampler,
                fx_binding,
                &lut_gpu.texture_view,
                &postfx_pipeline.lut_sampler,
            )),
        ),
    };

    let pass_descriptor = RenderPassDescriptor {
        label: Some("postfx_hdr_prepass"),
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
        &[view_uniform_offset.offset, postfx_uniform_index.index()],
    );
    render_pass.draw(0..3, 0..1);
}

type GradingPassViewQueryData = (
    &'static ExtractedCamera,
    &'static ViewUniformOffset,
    &'static ViewTarget,
    &'static ViewPostFxPipelines,
    &'static PostFxRenderSettings,
    &'static DynamicUniformIndex<PostFxUniform>,
    &'static mut PostFxBindGroups,
);

#[allow(clippy::too_many_arguments)]
fn postfx_grading_pass(
    view: ViewQuery<GradingPassViewQueryData>,
    pipeline_cache: Res<PipelineCache>,
    postfx_pipeline: Res<PostFxPipeline>,
    view_uniforms: Res<ViewUniforms>,
    postfx_uniforms: Res<ComponentUniforms<PostFxUniform>>,
    gpu_images: Res<RenderAssets<GpuImage>>,
    fallback_image: Res<FallbackImage>,
    mut ctx: RenderContext,
) {
    let (
        camera,
        view_uniform_offset,
        target,
        pipelines,
        settings,
        postfx_uniform_index,
        mut bind_groups,
    ) = view.into_inner();

    if settings.uniform.flags.y <= 0.5 {
        return;
    }
    if let Some(viewport) = &camera.viewport
        && (viewport.physical_size.x == 0 || viewport.physical_size.y == 0)
    {
        return;
    }

    let Some(pipeline) = pipeline_cache.get_render_pipeline(pipelines.grading_pipeline) else {
        return;
    };
    let Some(view_buf) = view_uniforms.uniforms.buffer() else {
        return;
    };
    let Some(fx_buf) = postfx_uniforms.uniforms().buffer() else {
        return;
    };
    let Some(view_binding) = view_uniforms.uniforms.binding() else {
        return;
    };
    let Some(fx_binding) = postfx_uniforms.uniforms().binding() else {
        return;
    };

    let post_process = target.post_process_write();
    let source = post_process.source;
    let destination = post_process.destination;

    let lut_gpu = gpu_images
        .get(&settings.lut_image)
        .unwrap_or(&fallback_image.d3);
    let view_buf_id = view_buf.id();
    let fx_buf_id = fx_buf.id();
    let src_id = source.id();
    let lut_id = lut_gpu.texture_view.id();

    let slot = if bind_groups
        .grading_a
        .as_ref()
        .is_some_and(|(_, _, s, _, _)| *s == src_id)
    {
        &mut bind_groups.grading_a
    } else if bind_groups
        .grading_b
        .as_ref()
        .is_some_and(|(_, _, s, _, _)| *s == src_id)
    {
        &mut bind_groups.grading_b
    } else if bind_groups.grading_a.is_none() {
        &mut bind_groups.grading_a
    } else {
        &mut bind_groups.grading_b
    };

    let needs_rebuild = !matches!(
        slot,
        Some((vb, fb, s, l, _)) if *vb == view_buf_id && *fb == fx_buf_id && *s == src_id && *l == lut_id
    );
    if needs_rebuild {
        let bg = ctx.render_device().create_bind_group(
            Some("postfx_grading_bg"),
            &pipeline_cache.get_bind_group_layout(&postfx_pipeline.layout_no_depth),
            &BindGroupEntries::sequential((
                view_binding,
                source,
                &postfx_pipeline.screen_sampler,
                fx_binding,
                &lut_gpu.texture_view,
                &postfx_pipeline.lut_sampler,
            )),
        );
        *slot = Some((view_buf_id, fx_buf_id, src_id, lut_id, bg));
    }

    let Some((_, _, _, _, bind_group)) = slot.as_ref() else {
        return;
    };

    let pass_descriptor = RenderPassDescriptor {
        label: Some("postfx_grading_pass"),
        color_attachments: &[Some(RenderPassColorAttachment {
            view: destination,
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
        bind_group,
        &[view_uniform_offset.offset, postfx_uniform_index.index()],
    );
    render_pass.draw(0..3, 0..1);
}
