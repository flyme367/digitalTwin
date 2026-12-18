//! Offscreen chart exports for the browser renderer.

use std::{cell::RefCell, collections::VecDeque};

use bevy::{
    camera::{RenderTarget, visibility::RenderLayers},
    core_pipeline::tonemapping::Tonemapping,
    ecs as bevy_ecs,
    prelude::{
        App, Assets, Camera, Camera2d, ClearColorConfig, Color, Commands, Component, Entity,
        Handle, Image, Msaa, On, Plugin, Query, ResMut, Update, default,
    },
    render::{
        render_resource::TextureFormat,
        view::screenshot::{Screenshot, ScreenshotCaptured, save_to_disk},
    },
};
use bevy_egui::{EguiContext, EguiContextSettings, EguiFullOutput};
use egui::{FontDefinitions, Pos2, RawInput, Rect, ViewportId, vec2};

use crate::{
    Chart,
    paint::{self, ChartInteraction, ChartPointer, ChartTime},
};

const MAX_EXPORT_SIDE: f32 = 4096.0;
const MAX_PENDING_EXPORTS: usize = 4;
// Allow the render target, glyph atlas, and render pipeline to become ready.
const CAPTURE_AFTER_FRAMES: u32 = 60;
const CAPTURE_TIMEOUT_FRAMES: u32 = 900;

thread_local! {
    static REQUESTS: RefCell<VecDeque<ExportRequest>> = const { RefCell::new(VecDeque::new()) };
}

struct ExportRequest {
    chart: Chart,
    interaction: ChartInteraction,
    fonts: FontDefinitions,
    time: ChartTime,
}

#[derive(Component)]
struct ExportCapture {
    request: ExportRequest,
    image: Handle<Image>,
    size: [f32; 2],
    frames: u32,
    screenshot: Option<Entity>,
}

/// Renders requested chart images on an isolated Bevy target before downloading them.
pub struct ChartExportPlugin;

impl Plugin for ChartExportPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Update, (start_export, paint_export));
    }
}

pub(crate) fn request(
    chart: &Chart,
    interaction: &ChartInteraction,
    painter: &egui::Painter,
    time: ChartTime,
) {
    let fonts = painter.ctx().fonts(|fonts| fonts.definitions().clone());
    let request = ExportRequest {
        chart: chart.clone(),
        interaction: interaction.clone(),
        fonts,
        time,
    };
    REQUESTS.with_borrow_mut(|requests| {
        if requests.len() < MAX_PENDING_EXPORTS {
            requests.push_back(request);
        }
    });
}

fn export_dimensions(chart: &Chart) -> (u32, u32) {
    let width = chart.style.ref_width.max(1.0);
    let height = chart.style.ref_height.max(1.0);
    let scale = (MAX_EXPORT_SIDE / width.max(height)).min(1.0);
    (
        (width * scale).round().max(1.0) as u32,
        (height * scale).round().max(1.0) as u32,
    )
}

fn start_export(
    mut commands: Commands,
    mut images: ResMut<Assets<Image>>,
    active: Query<&ExportCapture>,
) {
    if !active.is_empty() {
        return;
    }
    let Some(request) = REQUESTS.with_borrow_mut(VecDeque::pop_front) else {
        return;
    };
    let (width, height) = export_dimensions(&request.chart);
    let image = images.add(Image::new_target_texture(
        width,
        height,
        TextureFormat::Rgba8UnormSrgb,
        None,
    ));
    let mut context = EguiContext::default();
    context.get_mut().set_fonts(request.fonts.clone());
    commands.spawn((
        Camera2d,
        Camera {
            clear_color: ClearColorConfig::Custom(Color::WHITE),
            ..default()
        },
        RenderTarget::Image(image.clone().into()),
        RenderLayers::none(),
        Msaa::Off,
        Tonemapping::None,
        context,
        EguiContextSettings {
            run_manually: true,
            enable_ime: false,
            ..default()
        },
        ExportCapture {
            request,
            image,
            size: [width as f32, height as f32],
            frames: 0,
            screenshot: None,
        },
    ));
}

fn paint_export(
    mut commands: Commands,
    mut captures: Query<(
        Entity,
        &mut ExportCapture,
        &mut EguiContext,
        &mut EguiFullOutput,
    )>,
) {
    for (entity, mut capture, mut context, mut output) in &mut captures {
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(capture.size[0], capture.size[1]));
        let mut input = RawInput {
            screen_rect: Some(rect),
            time: Some(capture.request.time.unix_seconds),
            ..default()
        };
        input
            .viewports
            .entry(ViewportId::ROOT)
            .or_default()
            .native_pixels_per_point = Some(1.0);
        let ctx = context.get_mut();
        crate::compositing::set_export_white(ctx);
        ctx.begin_pass(input);
        let mut interaction = capture.request.interaction.clone();
        paint::draw_interactive(
            &ctx.layer_painter(egui::LayerId::background()),
            &capture.request.chart,
            rect,
            ChartPointer::default(),
            &mut interaction,
            capture.request.time,
            None,
        );
        output.0 = Some(ctx.end_pass());
        capture.frames += 1;
        if capture.frames == CAPTURE_AFTER_FRAMES {
            let screenshot = commands
                .spawn(Screenshot::image(capture.image.clone()))
                .observe(
                    move |event: On<ScreenshotCaptured>, mut commands: Commands| {
                        let mut save = save_to_disk("Gradient Stacked Area Chart.png");
                        save(event);
                        commands.entity(entity).despawn();
                    },
                )
                .id();
            capture.screenshot = Some(screenshot);
        } else if capture.frames >= CAPTURE_TIMEOUT_FRAMES {
            if let Some(screenshot) = capture.screenshot {
                commands.entity(screenshot).despawn();
            }
            commands.entity(entity).despawn();
        }
    }
}
