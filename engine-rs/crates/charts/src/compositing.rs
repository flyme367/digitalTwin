use std::sync::{Arc, LazyLock};

use egui::{
    ClippedPrimitive, Painter, Shape,
    epaint::{PaintCallback, Primitive},
};

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
use bevy::{
    asset::load_internal_asset,
    prelude::{Added, App, IntoScheduleConfigs, Plugin, PostUpdate, PreUpdate, Query},
    shader::Shader,
};
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
use bevy_egui::{EguiContext, EguiPostUpdateSet, EguiRenderOutput, render::EGUI_SHADER_HANDLE};

enum BlendBoundary {
    Begin,
    End,
    GammaBegin,
    GammaEnd,
}

static BEGIN: LazyLock<Arc<BlendBoundary>> = LazyLock::new(|| Arc::new(BlendBoundary::Begin));
static END: LazyLock<Arc<BlendBoundary>> = LazyLock::new(|| Arc::new(BlendBoundary::End));
static GAMMA_BEGIN: LazyLock<Arc<BlendBoundary>> =
    LazyLock::new(|| Arc::new(BlendBoundary::GammaBegin));
static GAMMA_END: LazyLock<Arc<BlendBoundary>> =
    LazyLock::new(|| Arc::new(BlendBoundary::GammaEnd));

fn add_boundary(painter: &Painter, boundary: &Arc<BlendBoundary>) {
    // Egui splits meshes at callbacks, so charts can share an atlas with the surrounding UI.
    painter.add(Shape::Callback(PaintCallback {
        rect: painter.clip_rect(),
        callback: boundary.clone(),
    }));
}

fn encode_chart_meshes(primitives: &mut Vec<ClippedPrimitive>) {
    let mut chart = false;
    primitives.retain_mut(|item| {
        match &mut item.primitive {
            Primitive::Callback(callback) => {
                if let Some(boundary) = callback.callback.downcast_ref::<BlendBoundary>() {
                    chart = matches!(boundary, BlendBoundary::Begin | BlendBoundary::GammaEnd);
                    return false;
                }
            }
            Primitive::Mesh(mesh) if chart => {
                for vertex in &mut mesh.vertices {
                    // UV.y is normalized in canvas meshes. The vertex shader decodes the
                    // offset before interpolation or texture sampling.
                    vertex.uv.y -= 4.0;
                }
            }
            Primitive::Mesh(_) => {}
        }
        true
    });
}

#[cfg(any(test, all(target_arch = "wasm32", target_os = "unknown")))]
fn context_key() -> egui::Id {
    egui::Id::new("digitaltwin-chart-compositing")
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn transparent_surface_key() -> egui::Id {
    egui::Id::new("digitaltwin-chart-transparent-surface")
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn export_white_key() -> egui::Id {
    egui::Id::new("digitaltwin-chart-export-white")
}

#[cfg(all(feature = "browser", target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn set_transparent_surface(context: &egui::Context) {
    context.data_mut(|data| data.insert_temp(transparent_surface_key(), true));
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn set_export_white(context: &egui::Context) {
    context.data_mut(|data| data.insert_temp(export_white_key(), true));
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn export_white(painter: &Painter) -> bool {
    painter
        .ctx()
        .data(|data| data.get_temp::<bool>(export_white_key()).unwrap_or(false))
}

const fn area_opacity_factor(enabled: bool, transparent_surface: bool) -> f32 {
    // Approximate canvas-style blending on the default dark opaque artboard.
    // Images and unusual backdrops still need a destination-aware compositor.
    if enabled && !transparent_surface {
        0.4
    } else {
        1.0
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn area_gradient_opacity_factor(painter: &Painter) -> f32 {
    painter.ctx().data(|data| {
        area_opacity_factor(
            data.get_temp::<bool>(context_key()).unwrap_or(false),
            data.get_temp::<bool>(transparent_surface_key())
                .unwrap_or(false),
        )
    })
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn begin_chart(painter: &Painter) -> bool {
    let enabled = painter
        .ctx()
        .data(|data| data.get_temp::<bool>(context_key()).unwrap_or(false));
    if enabled {
        add_boundary(painter, &BEGIN);
    }
    enabled
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn end_chart(painter: &Painter) {
    add_boundary(painter, &END);
}

/// Use egui's text coverage blending within an otherwise linear chart.
#[cfg(any(test, all(target_arch = "wasm32", target_os = "unknown")))]
pub(crate) fn begin_text(painter: &Painter) -> bool {
    let enabled = painter
        .ctx()
        .data(|data| data.get_temp::<bool>(context_key()).unwrap_or(false));
    if enabled {
        add_boundary(painter, &GAMMA_BEGIN);
    }
    enabled
}

/// Use sRGB compositing for a translucent gradient inside a chart.
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn begin_gamma(painter: &Painter) -> bool {
    let enabled = painter.ctx().data(|data| {
        data.get_temp::<bool>(context_key()).unwrap_or(false)
            && data
                .get_temp::<bool>(transparent_surface_key())
                .unwrap_or(false)
    });
    if enabled {
        add_boundary(painter, &GAMMA_BEGIN);
    }
    enabled
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub(crate) fn end_gamma(painter: &Painter) {
    add_boundary(painter, &GAMMA_END);
}

/// Installs linear-light coverage blending for chart meshes in the Bevy canvas.
///
/// Add this after `EguiPlugin`.
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub struct ChartCompositingPlugin;

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
impl Plugin for ChartCompositingPlugin {
    fn build(&self, app: &mut App) {
        load_internal_asset!(
            app,
            EGUI_SHADER_HANDLE,
            "chart_compositing.wesl",
            Shader::from_wesl
        );
        app.add_systems(PreUpdate, enable_on_new_contexts)
            .add_systems(
                PostUpdate,
                encode_render_output
                    .after(EguiPostUpdateSet::ProcessOutput)
                    .before(EguiPostUpdateSet::PostProcessOutput),
            );
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn enable_on_new_contexts(mut contexts: Query<&mut EguiContext, Added<EguiContext>>) {
    for mut context in &mut contexts {
        context
            .get_mut()
            .data_mut(|data| data.insert_temp(context_key(), true));
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn encode_render_output(mut outputs: Query<&mut EguiRenderOutput>) {
    for mut output in &mut outputs {
        encode_chart_meshes(&mut output.paint_jobs);
    }
}

#[cfg(test)]
mod tests {
    use egui::{Color32, Context, LayerId, Pos2, RawInput, Rect, pos2};

    use super::{
        BEGIN, END, GAMMA_BEGIN, GAMMA_END, Primitive, add_boundary, area_opacity_factor,
        begin_text, context_key, encode_chart_meshes,
    };

    #[test]
    fn area_opacity_adjustment_applies_only_on_composited_surfaces() {
        assert_eq!(area_opacity_factor(false, false), 1.0);
        assert_eq!(area_opacity_factor(true, true), 1.0);
        assert_eq!(area_opacity_factor(true, false), 0.4);
    }

    #[test]
    fn blend_boundaries_keep_chart_meshes_separate_from_widgets() {
        let ctx = Context::default();
        ctx.begin_pass(RawInput::default());
        let painter = ctx.layer_painter(LayerId::background());
        let rect = Rect::from_min_max(Pos2::ZERO, pos2(20.0, 20.0));
        painter.rect_filled(rect, 0, Color32::WHITE);
        add_boundary(&painter, &BEGIN);
        painter.rect_filled(rect, 0, Color32::WHITE);
        add_boundary(&painter, &GAMMA_BEGIN);
        painter.rect_filled(rect, 0, Color32::WHITE);
        add_boundary(&painter, &GAMMA_END);
        painter.rect_filled(rect, 0, Color32::WHITE);
        add_boundary(&painter, &END);
        painter.rect_filled(rect, 0, Color32::WHITE);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        let mut primitives = ctx.tessellate(frame.shapes, frame.pixels_per_point);
        encode_chart_meshes(&mut primitives);

        assert_eq!(primitives.len(), 5);
        for (index, item) in primitives.iter().enumerate() {
            let Primitive::Mesh(mesh) = &item.primitive else {
                panic!("blend markers must be consumed before rendering");
            };
            assert!(!mesh.vertices.is_empty());
            assert!(
                mesh.vertices
                    .iter()
                    .all(|vertex| (vertex.uv.y < -2.0) == matches!(index, 1 | 3))
            );
        }
    }

    #[test]
    fn chart_text_uses_regular_coverage_blending() {
        let ctx = Context::default();
        ctx.begin_pass(RawInput::default());
        ctx.data_mut(|data| data.insert_temp(context_key(), true));
        let painter = ctx.layer_painter(LayerId::background());
        add_boundary(&painter, &BEGIN);
        assert!(begin_text(&painter));
        painter.text(
            pos2(4.0, 4.0),
            egui::Align2::LEFT_TOP,
            "Aa",
            egui::FontId::proportional(12.0),
            Color32::WHITE,
        );
        add_boundary(&painter, &GAMMA_END);
        add_boundary(&painter, &END);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        let mut primitives = ctx.tessellate(frame.shapes, frame.pixels_per_point);
        encode_chart_meshes(&mut primitives);
        let vertices = primitives
            .iter()
            .filter_map(|item| match &item.primitive {
                Primitive::Mesh(mesh) => Some(mesh.vertices.as_slice()),
                Primitive::Callback(_) => None,
            })
            .flatten()
            .collect::<Vec<_>>();
        assert!(!vertices.is_empty());
        assert!(vertices.iter().all(|vertex| vertex.uv.y >= 0.0));
    }
}
