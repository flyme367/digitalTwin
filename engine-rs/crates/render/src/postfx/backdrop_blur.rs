//! WebGPU 2-pass separable Gaussian foreground backdrop-blur render pass (`Core2d`).
//!
//! When a `foreboard` configures `background_blur_px > 0` or contains visible panels with
//! `panel_background_blur_px > 0`, the underlying 3D scene and 2D boards (`backboard` +
//! `active_board`) render into an offscreen composited target texture (`underlay_image`).
//! This pass reads that real composited texture on the GPU, runs a horizontal 13-tap Gaussian
//! blur followed by a vertical 13-tap Gaussian blur + rounded-rect SDF composite into the
//! window camera's [`ViewTarget`], and leaves the crisp `foreboard` `egui` pass to draw
//! cleanly on top without opaque frosted-overlay fallbacks.

use bevy::{
    asset::uuid_handle,
    core_pipeline::{Core2dSystems, FullscreenShader, schedule::Core2d},
    ecs::query::QueryItem,
    prelude::*,
    render::{
        GpuResourceAppExt, Render, RenderApp, RenderStartup, RenderSystems,
        camera::ExtractedCamera,
        extract_component::{
            ComponentUniforms, DynamicUniformIndex, ExtractComponent, ExtractComponentPlugin,
            UniformComponentPlugin,
        },
        render_asset::RenderAssets,
        render_resource::{
            BindGroup, BindGroupEntries, BindGroupLayoutDescriptor, BindGroupLayoutEntries,
            BufferId, CachedRenderPipelineId, ColorTargetState, ColorWrites, FilterMode,
            FragmentState, LoadOp, MipmapFilterMode, Operations, PipelineCache,
            RenderPassColorAttachment, RenderPassDescriptor, RenderPipelineDescriptor, Sampler,
            SamplerBindingType, SamplerDescriptor, ShaderStages, ShaderType,
            SpecializedRenderPipeline, SpecializedRenderPipelines, StoreOp, TextureFormat,
            TextureSampleType, TextureViewId,
            binding_types::{sampler, texture_2d, uniform_buffer},
        },
        renderer::{RenderContext, RenderDevice, ViewQuery},
        sync_component::SyncComponent,
        texture::{FallbackImage, GpuImage},
        view::{ExtractedView, ViewTarget, ViewUniform, ViewUniformOffset, ViewUniforms},
    },
    shader::Shader,
};
use digitaltwin_scene::{
    ActiveRole, ArtboardTransform, CanvasDocument, RenderMode, SceneView,
    compute_artboard_viewport, is_layer_effectively_hidden, layer_rect_on_board,
};

/// Shader handle for `backdrop_blur.wgsl`.
pub(super) const BACKDROP_BLUR_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("c3e91a12-74d8-4a5f-9e6b-5a12f08d4211");

/// Maximum simultaneous foreground backdrop-blur rectangles supported in a single GPU pass.
pub const MAX_BACKDROP_BLUR_RECTS: usize = 16;

/// Maximum blur radius in physical pixels clamped before shader dispatch.
const MAX_BLUR_RADIUS_PHYS_PX: f32 = 64.0;

/// Single 16-byte aligned backdrop-blur rectangle uploaded in [`BackdropBlurUniform`].
#[derive(ShaderType, Clone, Copy, Debug, PartialEq, Default)]
pub struct BackdropBlurRect {
    /// Normalized `[min_u, min_v, max_u, max_v]` viewport UV bounds.
    pub bounds_uv: Vec4,
    /// `(blur_radius_px, corner_radius_px, alpha_mul, tint_alpha)`.
    pub params: Vec4,
    /// `(linear_r, linear_g, linear_b, sheen_alpha)`.
    pub tint_rgba: Vec4,
}

/// 16-byte aligned uniform buffer driving the 2-pass WebGPU foreground backdrop-blur shader.
#[derive(Component, ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct BackdropBlurUniform {
    /// `(rect_count, viewport_width_px, viewport_height_px, scale_factor)`.
    pub meta: Vec4,
    /// Active foreground backdrop-blur rectangles ordered back-to-front.
    pub rects: [BackdropBlurRect; MAX_BACKDROP_BLUR_RECTS],
}

impl Default for BackdropBlurUniform {
    fn default() -> Self {
        Self {
            meta: Vec4::ZERO,
            rects: [BackdropBlurRect::default(); MAX_BACKDROP_BLUR_RECTS],
        }
    }
}

impl BackdropBlurUniform {
    /// Returns `true` when at least one foreground backdrop-blur rectangle is active.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.meta.x >= 0.5
    }

    /// Number of active foreground backdrop-blur rectangles (`0..=MAX_BACKDROP_BLUR_RECTS`).
    #[must_use]
    pub fn active_rect_count(&self) -> usize {
        (self
            .meta
            .x
            .round()
            .clamp(0.0, MAX_BACKDROP_BLUR_RECTS as f32)) as usize
    }
}

/// Main-world component attached to the dedicated `Camera2d` backdrop-blur pass entity.
#[derive(Component, Clone, Debug, Default)]
pub struct ForeboardBackdropBlurSettings {
    /// GPU uniform describing active blur rectangles, radii, corner radii, and glass tints.
    pub uniform: BackdropBlurUniform,
    /// Offscreen composited underlay texture (`Camera3d` + `backboard` + `active_board`).
    pub underlay_image: Handle<Image>,
}

impl SyncComponent<RenderApp> for ForeboardBackdropBlurSettings {
    type Target = (Self, BackdropBlurUniform);
}

impl ExtractComponent<RenderApp> for ForeboardBackdropBlurSettings {
    type QueryData = &'static Self;
    type QueryFilter = With<Camera2d>;
    type Out = (Self, BackdropBlurUniform);

    fn extract_component(item: QueryItem<'_, '_, Self::QueryData>) -> Option<Self::Out> {
        Some((item.clone(), item.uniform))
    }
}

fn srgb_rgba_to_linear_rgb([r, g, b, _]: [u8; 4]) -> [f32; 3] {
    let lin = Color::srgb_u8(r, g, b).to_linear();
    [lin.red, lin.green, lin.blue]
}

/// Computes the active WebGPU foreground backdrop-blur uniform for the current frame.
///
/// Collects:
/// 1. Full-foreboard blur when `foreboard.settings.background_enabled && background_blur_px > 0`.
/// 2. Individual visible foreboard panels with `layer.style.panel_background_blur_px > 0`
///    (preserving rounded-rect corner radii and opacity).
///
/// Returns an inactive [`BackdropBlurUniform`] (`is_active() == false`) whenever no foreboard
/// blur is required or the user is actively editing the foreboard in isolation (`ActiveRole::Fore`).
#[must_use]
pub fn resolve_foreboard_backdrop_blur(
    doc: &CanvasDocument,
    viewport_logical: [f32; 2],
    scale_factor: f32,
) -> BackdropBlurUniform {
    let mut uniform = BackdropBlurUniform::default();
    if doc.active_role == ActiveRole::Fore {
        return uniform;
    }
    let Some(fore) = doc.foreboard.as_ref() else {
        return uniform;
    };

    let vp_w = viewport_logical[0].max(1.0);
    let vp_h = viewport_logical[1].max(1.0);
    let dpr = if scale_factor.is_finite() && scale_factor > 0.05 {
        scale_factor
    } else {
        1.0
    };
    let settings = &doc.active_board.settings;
    let is_3d = doc.active_board.view == SceneView::Scene;
    let transform: ArtboardTransform = compute_artboard_viewport(
        [vp_w, vp_h],
        [settings.width_px, settings.height_px],
        doc.mode,
        settings.display_mode,
        doc.zoom,
        doc.pan_offset,
    );

    let (art_min_x, art_min_y, art_w, art_h) = if is_3d {
        (0.0_f32, 0.0_f32, vp_w, vp_h)
    } else {
        (
            transform.origin_x,
            transform.origin_y,
            settings.width_px * transform.scale_x,
            settings.height_px * transform.scale_y,
        )
    };
    if art_w <= 0.5 || art_h <= 0.5 {
        return uniform;
    }

    let mut count: usize = 0;
    // Match `artboard.rs`: in 2D Editor mode while editing the Backboard, foreboard overlays dim to 35%.
    let overlay_alpha =
        if !is_3d && doc.mode == RenderMode::Editor && doc.active_role == ActiveRole::Back {
            0.35_f32
        } else {
            1.0_f32
        };

    // 1. Foreboard-level background blur.
    if fore.settings.background_enabled
        && fore.settings.background_blur_px.is_finite()
        && fore.settings.background_blur_px > 0.01
    {
        let min_u = (art_min_x / vp_w).clamp(0.0, 1.0);
        let min_v = (art_min_y / vp_h).clamp(0.0, 1.0);
        let max_u = ((art_min_x + art_w) / vp_w).clamp(0.0, 1.0);
        let max_v = ((art_min_y + art_h) / vp_h).clamp(0.0, 1.0);
        if max_u > min_u + 1e-4 && max_v > min_v + 1e-4 {
            let blur_px =
                (fore.settings.background_blur_px * dpr).clamp(0.5, MAX_BLUR_RADIUS_PHYS_PX);
            let strength = (fore.settings.background_blur_px / 32.0).clamp(0.08, 0.72);
            // Keep frosted tint subtle so the real blurred underlying texture shines through.
            let tint_rgba = fore
                .settings
                .background_color
                .unwrap_or([0x1c, 0x22, 0x2a, 255]);
            let [tr, tg, tb] = srgb_rgba_to_linear_rgb(tint_rgba);
            let tint_alpha = if fore.settings.background_color.is_some() {
                // User's explicit background color is already composited by the foreboard egui pass;
                // add only a very gentle frosted veil here.
                (strength * 0.14).clamp(0.02, 0.16)
            } else {
                (strength * 0.22).clamp(0.04, 0.24)
            };
            let sheen_alpha = (strength * 0.05).clamp(0.0, 0.06);
            uniform.rects[count] = BackdropBlurRect {
                bounds_uv: Vec4::new(min_u, min_v, max_u, max_v),
                params: Vec4::new(blur_px, 0.0, overlay_alpha, tint_alpha),
                tint_rgba: Vec4::new(tr, tg, tb, sheen_alpha),
            };
            count += 1;
        }
    }

    // 2. Per-layer panel backdrop blur on foreboard layers (back-to-front).
    // Use `transform.scale_x` / `transform.scale_y` identically to `artboard.rs::draw_board_contents_with_options`
    // so GPU blur rects align pixel-for-pixel with egui panels in both 2D and 3D modes.
    let design_w = fore.settings.width_px.max(1.0);
    let design_h = fore.settings.height_px.max(1.0);
    let scale_x = transform.scale_x;
    let scale_y = transform.scale_y;

    for layer in &fore.layers {
        if count >= MAX_BACKDROP_BLUR_RECTS {
            break;
        }
        if is_layer_effectively_hidden(layer, &fore.layers) {
            continue;
        }
        let opacity = (layer.style.opacity * overlay_alpha).clamp(0.0, 1.0);
        if opacity <= 0.005 {
            continue;
        }
        let panel_blur = layer.style.panel_background_blur_px;
        if !panel_blur.is_finite() || panel_blur <= 0.01 {
            continue;
        }

        let local = layer_rect_on_board(layer, design_w, design_h);
        let w_logical = local.w * scale_x;
        let h_logical = local.h * scale_y;
        let x0 = art_min_x + local.x * scale_x;
        let y0 = art_min_y + local.y * scale_y;
        let x1 = x0 + w_logical;
        let y1 = y0 + h_logical;

        // Keep `bounds_uv` unclamped so `sd_rounded_box` computes the true panel center & corners
        // even when a card partially crosses a viewport edge (clipping flat rather than rounding).
        let min_u = x0 / vp_w;
        let min_v = y0 / vp_h;
        let max_u = x1 / vp_w;
        let max_v = y1 / vp_h;
        if max_u <= 0.0
            || min_u >= 1.0
            || max_v <= 0.0
            || min_v >= 1.0
            || max_u <= min_u + 1e-4
            || max_v <= min_v + 1e-4
        {
            continue;
        }

        let blur_px = (panel_blur * dpr).clamp(0.5, MAX_BLUR_RADIUS_PHYS_PX);
        let corner_logical = (layer.style.border_radius.max(0.0) * scale_x)
            .min((w_logical.min(h_logical) * 0.5).max(0.0));
        let corner_px = (corner_logical * dpr).clamp(0.0, 256.0);
        let [tr, tg, tb] = layer
            .style
            .panel_background
            .map_or([0.04, 0.06, 0.09], srgb_rgba_to_linear_rgb);
        let tint_alpha = ((panel_blur / 40.0).clamp(0.04, 0.25) * opacity).clamp(0.02, 0.25);
        let sheen_alpha = (0.03 * opacity).clamp(0.0, 0.05);

        uniform.rects[count] = BackdropBlurRect {
            bounds_uv: Vec4::new(min_u, min_v, max_u, max_v),
            params: Vec4::new(blur_px, corner_px, opacity, tint_alpha),
            tint_rgba: Vec4::new(tr, tg, tb, sheen_alpha),
        };
        count += 1;
    }

    if count > 0 {
        uniform.meta = Vec4::new(count as f32, vp_w * dpr, vp_h * dpr, dpr);
    }

    uniform
}

#[derive(Resource)]
struct BackdropBlurPipeline {
    layout_horiz: BindGroupLayoutDescriptor,
    layout_vert_composite: BindGroupLayoutDescriptor,
    sampler: Sampler,
    fullscreen_shader: FullscreenShader,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum BackdropBlurStage {
    Horizontal,
    VerticalComposite,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct BackdropBlurPipelineKey {
    stage: BackdropBlurStage,
    target_format: TextureFormat,
}

impl SpecializedRenderPipeline for BackdropBlurPipeline {
    type Key = BackdropBlurPipelineKey;

    fn specialize(&self, key: Self::Key) -> RenderPipelineDescriptor {
        let (label, layout, entry_point, shader_defs) = match key.stage {
            BackdropBlurStage::Horizontal => (
                "foreboard_backdrop_blur_h_pipeline",
                self.layout_horiz.clone(),
                "backdrop_blur_h",
                Vec::new(),
            ),
            BackdropBlurStage::VerticalComposite => (
                "foreboard_backdrop_blur_v_composite_pipeline",
                self.layout_vert_composite.clone(),
                "backdrop_blur_v_composite",
                vec!["VERTICAL_COMPOSITE".into()],
            ),
        };

        RenderPipelineDescriptor {
            label: Some(label.into()),
            layout: vec![layout],
            vertex: self.fullscreen_shader.to_vertex_state(),
            fragment: Some(FragmentState {
                shader: BACKDROP_BLUR_SHADER_HANDLE,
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

#[derive(Component)]
struct ViewBackdropBlurPipelines {
    horiz_pipeline: CachedRenderPipelineId,
    vert_pipeline: CachedRenderPipelineId,
}

fn init_backdrop_blur_pipeline(
    mut commands: Commands,
    render_device: Res<RenderDevice>,
    fullscreen_shader: Res<FullscreenShader>,
) {
    let layout_horiz = BindGroupLayoutDescriptor::new(
        "foreboard_backdrop_blur_h_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<BackdropBlurUniform>(true),
            ),
        ),
    );

    let layout_vert_composite = BindGroupLayoutDescriptor::new(
        "foreboard_backdrop_blur_v_layout",
        &BindGroupLayoutEntries::sequential(
            ShaderStages::FRAGMENT,
            (
                uniform_buffer::<ViewUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
                sampler(SamplerBindingType::Filtering),
                uniform_buffer::<BackdropBlurUniform>(true),
                texture_2d(TextureSampleType::Float { filterable: true }),
            ),
        ),
    );

    let sampler = render_device.create_sampler(&SamplerDescriptor {
        label: Some("foreboard_backdrop_blur_sampler"),
        mag_filter: FilterMode::Linear,
        min_filter: FilterMode::Linear,
        mipmap_filter: MipmapFilterMode::Linear,
        ..default()
    });

    commands.insert_resource(BackdropBlurPipeline {
        layout_horiz,
        layout_vert_composite,
        sampler,
        fullscreen_shader: fullscreen_shader.clone(),
    });
}

type BackdropBlurPipelineFilter = (With<ViewTarget>, With<ForeboardBackdropBlurSettings>);

fn prepare_backdrop_blur_pipelines(
    mut commands: Commands,
    pipeline_cache: Res<PipelineCache>,
    mut pipelines: ResMut<SpecializedRenderPipelines<BackdropBlurPipeline>>,
    blur_pipeline: Res<BackdropBlurPipeline>,
    views: Query<(Entity, &ExtractedView), BackdropBlurPipelineFilter>,
) {
    for (entity, view) in &views {
        let horiz_pipeline = pipelines.specialize(
            &pipeline_cache,
            &blur_pipeline,
            BackdropBlurPipelineKey {
                stage: BackdropBlurStage::Horizontal,
                target_format: view.target_format,
            },
        );
        let vert_pipeline = pipelines.specialize(
            &pipeline_cache,
            &blur_pipeline,
            BackdropBlurPipelineKey {
                stage: BackdropBlurStage::VerticalComposite,
                target_format: view.target_format,
            },
        );
        commands.entity(entity).insert(ViewBackdropBlurPipelines {
            horiz_pipeline,
            vert_pipeline,
        });
    }
}

#[derive(Component, Default)]
struct BackdropBlurBindGroups {
    horiz: Option<(BufferId, BufferId, TextureViewId, BindGroup)>,
    vert_a: Option<(BufferId, BufferId, TextureViewId, TextureViewId, BindGroup)>,
    vert_b: Option<(BufferId, BufferId, TextureViewId, TextureViewId, BindGroup)>,
}

type BackdropBlurBindGroupFilter = (
    With<ViewTarget>,
    With<ForeboardBackdropBlurSettings>,
    Without<BackdropBlurBindGroups>,
);

fn prepare_backdrop_blur_bind_groups(
    mut commands: Commands,
    views: Query<Entity, BackdropBlurBindGroupFilter>,
) {
    for entity in &views {
        commands
            .entity(entity)
            .insert(BackdropBlurBindGroups::default());
    }
}

type BackdropBlurViewQueryData = (
    &'static ExtractedCamera,
    &'static ViewUniformOffset,
    &'static ViewTarget,
    &'static ViewBackdropBlurPipelines,
    &'static ForeboardBackdropBlurSettings,
    &'static DynamicUniformIndex<BackdropBlurUniform>,
    &'static mut BackdropBlurBindGroups,
);

#[allow(clippy::too_many_arguments)]
fn foreboard_backdrop_blur_pass(
    view: ViewQuery<BackdropBlurViewQueryData>,
    pipeline_cache: Res<PipelineCache>,
    blur_pipeline: Res<BackdropBlurPipeline>,
    view_uniforms: Res<ViewUniforms>,
    blur_uniforms: Res<ComponentUniforms<BackdropBlurUniform>>,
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
        blur_uniform_index,
        mut bind_groups,
    ) = view.into_inner();

    if !settings.uniform.is_active() {
        return;
    }
    if let Some(viewport) = &camera.viewport
        && (viewport.physical_size.x == 0 || viewport.physical_size.y == 0)
    {
        return;
    }

    let Some(h_pipeline) = pipeline_cache.get_render_pipeline(pipelines.horiz_pipeline) else {
        return;
    };
    let Some(v_pipeline) = pipeline_cache.get_render_pipeline(pipelines.vert_pipeline) else {
        return;
    };
    let Some(view_buf) = view_uniforms.uniforms.buffer() else {
        return;
    };
    let Some(blur_buf) = blur_uniforms.uniforms().buffer() else {
        return;
    };
    let Some(view_binding) = view_uniforms.uniforms.binding() else {
        return;
    };
    let Some(blur_binding) = blur_uniforms.uniforms().binding() else {
        return;
    };

    let underlay_gpu = gpu_images
        .get(&settings.underlay_image)
        .unwrap_or(&fallback_image.d2);
    let view_buf_id = view_buf.id();
    let blur_buf_id = blur_buf.id();
    let underlay_id = underlay_gpu.texture_view.id();

    // Pass 1: Horizontal 13-tap Gaussian blur from `underlay_image` -> `target` ping-pong slot.
    let pass1 = target.post_process_write();
    let h_needs_rebuild = !matches!(
        bind_groups.horiz,
        Some((vb, bb, uid, _)) if vb == view_buf_id && bb == blur_buf_id && uid == underlay_id
    );
    if h_needs_rebuild {
        let bg = ctx.render_device().create_bind_group(
            Some("foreboard_backdrop_blur_h_bg"),
            &pipeline_cache.get_bind_group_layout(&blur_pipeline.layout_horiz),
            &BindGroupEntries::sequential((
                view_binding.clone(),
                &underlay_gpu.texture_view,
                &blur_pipeline.sampler,
                blur_binding.clone(),
            )),
        );
        bind_groups.horiz = Some((view_buf_id, blur_buf_id, underlay_id, bg));
    }
    let Some((_, _, _, h_bind_group)) = bind_groups.horiz.as_ref() else {
        return;
    };
    {
        let pass_desc = RenderPassDescriptor {
            label: Some("foreboard_backdrop_blur_h_pass"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: pass1.destination,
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
        let mut render_pass = ctx.command_encoder().begin_render_pass(&pass_desc);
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
        render_pass.set_pipeline(h_pipeline);
        render_pass.set_bind_group(
            0,
            h_bind_group,
            &[view_uniform_offset.offset, blur_uniform_index.index()],
        );
        render_pass.draw(0..3, 0..1);
    }

    // Pass 2: Vertical 13-tap Gaussian blur + rounded-rect SDF composite against crisp underlay.
    let pass2 = target.post_process_write();
    let horiz_src_id = pass2.source.id();
    let v_slot = if bind_groups
        .vert_a
        .as_ref()
        .is_some_and(|(_, _, _, hid, _)| *hid == horiz_src_id)
    {
        &mut bind_groups.vert_a
    } else if bind_groups
        .vert_b
        .as_ref()
        .is_some_and(|(_, _, _, hid, _)| *hid == horiz_src_id)
    {
        &mut bind_groups.vert_b
    } else if bind_groups.vert_a.is_none() {
        &mut bind_groups.vert_a
    } else {
        &mut bind_groups.vert_b
    };
    let v_needs_rebuild = !matches!(
        v_slot,
        Some((vb, bb, uid, hid, _))
            if *vb == view_buf_id
                && *bb == blur_buf_id
                && *uid == underlay_id
                && *hid == horiz_src_id
    );
    if v_needs_rebuild {
        let bg = ctx.render_device().create_bind_group(
            Some("foreboard_backdrop_blur_v_bg"),
            &pipeline_cache.get_bind_group_layout(&blur_pipeline.layout_vert_composite),
            &BindGroupEntries::sequential((
                view_binding,
                &underlay_gpu.texture_view,
                &blur_pipeline.sampler,
                blur_binding,
                pass2.source,
            )),
        );
        *v_slot = Some((view_buf_id, blur_buf_id, underlay_id, horiz_src_id, bg));
    }
    let Some((_, _, _, _, v_bind_group)) = v_slot.as_ref() else {
        return;
    };
    {
        let pass_desc = RenderPassDescriptor {
            label: Some("foreboard_backdrop_blur_v_composite_pass"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: pass2.destination,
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
        let mut render_pass = ctx.command_encoder().begin_render_pass(&pass_desc);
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
        render_pass.set_pipeline(v_pipeline);
        render_pass.set_bind_group(
            0,
            v_bind_group,
            &[view_uniform_offset.offset, blur_uniform_index.index()],
        );
        render_pass.draw(0..3, 0..1);
    }
}

/// Registers the WebGPU foreground backdrop-blur pipelines and `Core2d` render pass on `app`.
pub(super) fn register_backdrop_blur_plugin(app: &mut App) {
    app.add_plugins((
        ExtractComponentPlugin::<ForeboardBackdropBlurSettings>::default(),
        UniformComponentPlugin::<BackdropBlurUniform>::default(),
    ));

    let Some(render_app) = app.get_sub_app_mut(RenderApp) else {
        return;
    };

    render_app
        .init_gpu_resource::<SpecializedRenderPipelines<BackdropBlurPipeline>>()
        .add_systems(RenderStartup, init_backdrop_blur_pipeline)
        .add_systems(
            Render,
            (
                prepare_backdrop_blur_pipelines.in_set(RenderSystems::Prepare),
                prepare_backdrop_blur_bind_groups.in_set(RenderSystems::PrepareBindGroups),
            ),
        )
        .add_systems(
            Core2d,
            foreboard_backdrop_blur_pass.in_set(Core2dSystems::PostProcess),
        );
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::{
        BoardLayerStack, BoardSettings, CameraPose, LayerNode, WidgetCategory, WidgetConfig,
        WidgetStyle, ZoomMode,
    };

    fn base_doc(view: SceneView) -> CanvasDocument {
        CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "main".into(),
                name: "主看板".into(),
                view,
                camera: CameraPose::default(),
                settings: BoardSettings {
                    width_px: 1920.0,
                    height_px: 1080.0,
                    ..BoardSettings::default()
                },
                layers: Vec::new(),
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
            transition: None,
        }
    }

    fn make_fore_layer(id: &str, blur_px: f32, radius_px: f32) -> LayerNode {
        LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Text,
            preset_id: Some("text-card".into()),
            center: [0.0, 0.0, 0.0],
            size: [4.8, 1.0, 2.7],
            color: [0.2, 0.6, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle {
                opacity: 0.9,
                border_radius: radius_px,
                panel_background: Some([20, 30, 48, 180]),
                panel_background_blur_px: blur_px,
                ..WidgetStyle::default()
            },
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn inactive_when_no_foreboard_or_zero_blur() {
        let mut doc = base_doc(SceneView::Board);
        assert!(!resolve_foreboard_backdrop_blur(&doc, [1920.0, 1080.0], 2.0).is_active());

        doc.foreboard = Some(BoardLayerStack {
            id: "fore".into(),
            name: "前景".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                background_enabled: true,
                background_blur_px: 0.0,
                ..BoardSettings::default()
            },
            layers: vec![make_fore_layer("p0", 0.0, 8.0)],
            twin_scene_doc: None,
        });
        assert!(!resolve_foreboard_backdrop_blur(&doc, [1920.0, 1080.0], 2.0).is_active());
    }

    #[test]
    fn resolves_full_viewport_blur_over_3d_scene_and_panel_blur_rects() {
        let mut doc = base_doc(SceneView::Scene);
        let mut hidden_panel = make_fore_layer("hidden", 20.0, 8.0);
        hidden_panel.hidden = true;
        doc.foreboard = Some(BoardLayerStack {
            id: "fore".into(),
            name: "前景".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                width_px: 1920.0,
                height_px: 1080.0,
                background_enabled: true,
                background_blur_px: 14.0,
                background_color: Some([12, 24, 40, 140]),
                ..BoardSettings::default()
            },
            layers: vec![make_fore_layer("panel-1", 12.0, 10.0), hidden_panel],
            twin_scene_doc: None,
        });

        let u = resolve_foreboard_backdrop_blur(&doc, [1920.0, 1080.0], 2.0);
        assert!(u.is_active());
        assert_eq!(u.active_rect_count(), 2);
        // Full-viewport foreboard rect
        assert_eq!(u.rects[0].bounds_uv, Vec4::new(0.0, 0.0, 1.0, 1.0));
        assert!((u.rects[0].params.x - 28.0).abs() < 0.01);
        // Visible panel rect (hidden panel skipped)
        assert!((u.rects[1].params.x - 24.0).abs() < 0.01);
        assert!((u.rects[1].params.y - 20.0).abs() < 0.01);
        assert!((u.rects[1].params.z - 0.9).abs() < 0.01);
    }

    #[test]
    fn suppresses_foreboard_blur_when_editing_foreboard_directly() {
        let mut doc = base_doc(SceneView::Board);
        doc.active_role = ActiveRole::Fore;
        doc.foreboard = Some(BoardLayerStack {
            id: "fore".into(),
            name: "前景".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                background_enabled: true,
                background_blur_px: 18.0,
                ..BoardSettings::default()
            },
            layers: vec![make_fore_layer("panel-1", 16.0, 6.0)],
            twin_scene_doc: None,
        });
        assert!(!resolve_foreboard_backdrop_blur(&doc, [1280.0, 720.0], 1.0).is_active());
    }

    #[test]
    fn caps_blur_rects_at_max_and_clamps_physical_radius() {
        let mut doc = base_doc(SceneView::Board);
        let layers = (0..24)
            .map(|i| make_fore_layer(&format!("p-{i}"), 90.0, 4.0))
            .collect();
        doc.foreboard = Some(BoardLayerStack {
            id: "fore".into(),
            name: "前景".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                background_enabled: true,
                background_blur_px: 50.0,
                ..BoardSettings::default()
            },
            layers,
            twin_scene_doc: None,
        });

        let u = resolve_foreboard_backdrop_blur(&doc, [1920.0, 1080.0], 2.0);
        assert_eq!(u.active_rect_count(), MAX_BACKDROP_BLUR_RECTS);
        assert!((u.rects[0].params.x - MAX_BLUR_RADIUS_PHYS_PX).abs() < 0.01);
    }

    #[test]
    fn panel_rect_matches_artboard_transform_scale_in_non_16_9_3d_and_keeps_unclamped_offscreen_uvs()
     {
        let mut doc = base_doc(SceneView::Scene);
        let mut card = make_fore_layer("card", 16.0, 24.0);
        // Position partially past left edge (`x0 < 0`) so unclamped bounds_uv can be verified.
        card.center = [-9.6, 0.0, 0.0];
        card.size = [4.0, 1.0, 2.0];
        doc.foreboard = Some(BoardLayerStack {
            id: "fore".into(),
            name: "前景".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                width_px: 1920.0,
                height_px: 1080.0,
                background_enabled: true,
                background_blur_px: 0.0,
                ..BoardSettings::default()
            },
            layers: vec![card.clone()],
            twin_scene_doc: None,
        });

        let vp = [1280.0_f32, 800.0_f32];
        let u = resolve_foreboard_backdrop_blur(&doc, vp, 1.0);
        assert!(u.is_active());
        assert_eq!(u.active_rect_count(), 1);
        let tf = compute_artboard_viewport(
            vp,
            [1920.0, 1080.0],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        let local = layer_rect_on_board(&card, 1920.0, 1080.0);
        let expected_h_uv = (local.h * tf.scale_y) / vp[1];
        let actual_h_uv = u.rects[0].bounds_uv.w - u.rects[0].bounds_uv.y;
        assert!(
            (actual_h_uv - expected_h_uv).abs() < 1e-4,
            "3D panel blur height must match artboard transform.scale_y ({expected_h_uv}), got {actual_h_uv}"
        );
        assert!(
            u.rects[0].bounds_uv.x < 0.0,
            "partially off-screen panel must preserve unclamped min_u < 0 for true SDF corners"
        );
    }

    #[test]
    fn editor_backboard_role_dims_foreboard_blur_alpha() {
        let mut doc = base_doc(SceneView::Board);
        doc.mode = RenderMode::Editor;
        doc.active_role = ActiveRole::Back;
        doc.foreboard = Some(BoardLayerStack {
            id: "fore".into(),
            name: "前景".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                width_px: 1920.0,
                height_px: 1080.0,
                background_enabled: true,
                background_blur_px: 16.0,
                ..BoardSettings::default()
            },
            layers: vec![make_fore_layer("panel-1", 12.0, 8.0)],
            twin_scene_doc: None,
        });
        let u = resolve_foreboard_backdrop_blur(&doc, [1920.0, 1080.0], 1.0);
        assert!(u.is_active());
        assert!((u.rects[0].params.z - 0.35).abs() < 1e-4);
        assert!((u.rects[1].params.z - (0.9 * 0.35)).abs() < 1e-4);
    }
}
