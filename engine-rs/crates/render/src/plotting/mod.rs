//! M3.4 3D Plotting Suite (`Marker`, `Flyline`, `Fence`, `Pipeline`, `Streamer`, `Polygon`,
//! `Heatmap`, `VideoFusion`, `MilitaryPlot`), E8 diagnostics, UV-scrolling, and `DTEV` triggers (`F13`).

pub mod flyline_fence;
pub mod heatmap_bar;
pub mod markers;
pub mod military_plot;
pub mod pipeline_streamer;
pub mod triggers;
pub mod video_fusion;

use bevy::{
    asset::RenderAssetUsages,
    camera::visibility::RenderLayers,
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    light::{NotShadowCaster, NotShadowReceiver},
    math::Affine2,
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};
use digitaltwin_protocol::PlottingDiagnosticKind;
use digitaltwin_scene::{TwinNodeKind, TwinPropValue, TwinSceneNode, TwinWorldOriginSettings};
use lyon_tessellation::FillTessellator;

use crate::{
    postfx::{SceneRuntimeClock, enu_offset_vec3, parse_hex_color, resolve_world_origin_llh},
    registry::NodeWorldBounds,
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
};

/// Diagnostic code emitted during 3D plotting parsing and E8 validation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlottingDiagnosticCode {
    /// Coordinate string contained full-width Chinese commas (`，`, U+FF0C) normalized to `,`.
    ChineseCommaNormalized,
    /// Two or more marker items shared an identical `mark-key` and were disambiguated.
    DuplicateMarkerKey,
    /// Input points or dimensions were insufficient or degenerate and fell back safely.
    DegenerateGeometry,
}

/// Deterministic diagnostic record emitted for E8 validation and malformed plotting inputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlottingDiagnostic {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Target scene node ID.
    pub node_id: String,
    /// Diagnostic classification.
    pub code: PlottingDiagnosticCode,
    /// Human-readable description.
    pub message: String,
}

/// Resource storing recent E8 plotting diagnostics per slot.
#[derive(Resource, Default, Debug, Clone)]
pub struct PlottingDiagnostics {
    /// Recorded diagnostic items.
    pub entries: Vec<PlottingDiagnostic>,
}

impl PlottingDiagnostics {
    /// Clears diagnostics recorded for `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        self.entries.retain(|d| d.slot != slot);
    }

    /// Appends a diagnostic record (bounded to avoid unbounded memory growth).
    pub fn push(&mut self, diag: PlottingDiagnostic) {
        if self.entries.len() >= 512 {
            let drain_count = self.entries.len() / 2;
            self.entries.drain(..drain_count);
        }
        self.entries.push(diag);
    }
}

/// Marker component driving per-frame UV scrolling via [`StandardMaterial::uv_transform`].
#[derive(Component, Debug, Clone)]
pub struct UvScrollAnim {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// UV translation velocity in texture units per second.
    pub speed: Vec2,
    /// Current accumulated UV translation offset (wrapped to `[0, 1)`).
    pub offset: Vec2,
    /// Target material handle updated each frame.
    pub material: Handle<StandardMaterial>,
    /// Textures requiring `ImageAddressMode::Repeat` sampler configuration.
    pub repeat_textures: Vec<Handle<Image>>,
    /// Tracks whether repeat samplers have been applied to loaded textures.
    pub samplers_applied: bool,
    /// When true, emissive glow is active only during night phase (`SceneRuntimeClock::is_night`).
    pub emissive_at_night: bool,
    /// Base linear emissive color applied when active.
    pub base_emissive: LinearRgba,
    /// When true and no custom texture is bound yet, attach a repeating procedural pulse texture.
    pub use_procedural_fallback: bool,
    /// Optional per-node procedural texture (e.g. weighted streamer comet gradient) bound on Frame 1.
    pub pending_procedural_image: Option<Image>,
}

/// Camera-distance LOD culling component for plotting entities.
#[derive(Component, Debug, Clone, Copy)]
pub struct PlottingLodCull {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Minimum visible distance from active slot camera (`0.0` = no near clip).
    pub min_distance: f32,
    /// Maximum visible distance from active slot camera (`<= 0.0` = unlimited).
    pub max_distance: f32,
    /// Reference world-space center used for distance evaluation.
    pub world_center: Vec3,
}

/// Component queued on a plotting root entity to flush E8 diagnostics into [`PlottingDiagnostics`].
#[derive(Component, Debug, Clone)]
pub struct PendingPlottingDiagnostics {
    /// Queued diagnostic items.
    pub diagnostics: Vec<PlottingDiagnostic>,
}

/// Queues [`PlottingDiagnosticCode::ChineseCommaNormalized`] entries on `root` when any field
/// in `fields` contained a full-width Chinese comma (`，`, U+FF0C).
pub(crate) fn queue_chinese_comma_diagnostics(
    commands: &mut Commands,
    root: Entity,
    slot: usize,
    node_id: &str,
    fields: Vec<String>,
) {
    if fields.is_empty() {
        return;
    }
    let diagnostics = fields
        .into_iter()
        .map(|field| PlottingDiagnostic {
            slot,
            node_id: node_id.to_owned(),
            code: PlottingDiagnosticCode::ChineseCommaNormalized,
            message: format!("Normalized Chinese comma (，) in plotting field '{field}'"),
        })
        .collect();
    commands
        .entity(root)
        .insert(PendingPlottingDiagnostics { diagnostics });
}

const fn to_proto_diag_code(code: PlottingDiagnosticCode) -> PlottingDiagnosticKind {
    match code {
        PlottingDiagnosticCode::ChineseCommaNormalized => {
            PlottingDiagnosticKind::ChineseCommaNormalized
        }
        PlottingDiagnosticCode::DuplicateMarkerKey => PlottingDiagnosticKind::DuplicateMarkerKey,
        PlottingDiagnosticCode::DegenerateGeometry => PlottingDiagnosticKind::DegenerateGeometry,
    }
}

/// Flushes queued [`PendingPlottingDiagnostics`] into [`PlottingDiagnostics`] and `DTEV` [`crate::events3d::Pending3dEvents`].
pub fn flush_pending_plotting_diagnostics(
    mut commands: Commands,
    mut diagnostics: ResMut<PlottingDiagnostics>,
    mut pending_events: Option<ResMut<crate::events3d::Pending3dEvents>>,
    pending: Query<(Entity, &PendingPlottingDiagnostics)>,
) {
    for (entity, item) in &pending {
        for diag in &item.diagnostics {
            diagnostics.push(diag.clone());
            if let Some(events) = pending_events.as_deref_mut() {
                events.push_plotting_diagnostic(
                    diag.slot,
                    "",
                    &diag.node_id,
                    to_proto_diag_code(diag.code),
                    &diag.message,
                );
            }
        }
        commands
            .entity(entity)
            .remove::<PendingPlottingDiagnostics>();
    }
}

/// Clamps `v` to `[min, max]`, substituting `fallback` when `v` is non-finite (`NaN`/`Inf`).
#[inline]
#[must_use]
pub(crate) fn finite_clamp(v: f32, fallback: f32, min: f32, max: f32) -> f32 {
    if v.is_finite() { v } else { fallback }.clamp(min, max)
}

/// Filters `points` to finite [`Vec3`] values (`p.is_finite()`).
#[inline]
#[must_use]
pub(crate) fn filter_finite_vec3(points: &[Vec3]) -> Vec<Vec3> {
    points.iter().copied().filter(|p| p.is_finite()).collect()
}

/// Deferred texture binder polling [`crate::asset_hub::BinaryAssetHub`] when plotting `.webp`/`.png`
/// textures arrive asynchronously after initial entity spawn.
#[derive(Component, Debug, Clone)]
pub struct PendingPlottingMaterialTextures {
    /// Target material handle.
    pub material: Handle<StandardMaterial>,
    /// Optional `base_color_texture` URL key (sRGB).
    pub base_url: Option<String>,
    /// Optional `emissive_texture` URL key (sRGB).
    pub emissive_url: Option<String>,
    /// Optional standalone opacity/alpha mask URL key (linear -> composited into alpha channel, `DEF-TWIN-11`/`DEF-TWIN-21`).
    pub alpha_url: Option<String>,
    /// Optional `metallic_roughness_texture` URL key (linear, `DEF-TWIN-11`).
    pub rough_metal_url: Option<String>,
    /// Optional `normal_map_texture` / bump URL key (linear, `DEF-TWIN-21`).
    pub normal_url: Option<String>,
    /// Whether `base_url` has been bound.
    pub base_bound: bool,
    /// Whether `emissive_url` has been bound.
    pub emissive_bound: bool,
    /// Whether `alpha_url` has been composited & bound.
    pub alpha_bound: bool,
    /// Whether `rough_metal_url` has been bound.
    pub rough_metal_bound: bool,
    /// Whether `normal_url` has been bound.
    pub normal_bound: bool,
    /// Configure `ImageAddressMode::Repeat` on bound textures.
    pub repeat_u: bool,
    /// Configure `ImageAddressMode::Repeat` on V axis (false = `ClampToEdge` for vertical walls).
    pub repeat_v: bool,
}

impl Default for PendingPlottingMaterialTextures {
    fn default() -> Self {
        Self {
            material: Handle::default(),
            base_url: None,
            emissive_url: None,
            alpha_url: None,
            rough_metal_url: None,
            normal_url: None,
            base_bound: true,
            emissive_bound: true,
            alpha_bound: true,
            rough_metal_bound: true,
            normal_bound: true,
            repeat_u: true,
            repeat_v: true,
        }
    }
}

/// Composites a linear alpha/opacity mask image onto an optional sRGB base image (or opaque white RGB
/// when `base` is `None`, preserving `StandardMaterial.base_color` and `Mesh::ATTRIBUTE_COLOR` gradients).
#[must_use]
pub fn composite_alpha_mask_image(base: Option<&Image>, alpha_mask: &Image) -> Option<Image> {
    let aw = alpha_mask.texture_descriptor.size.width as usize;
    let ah = alpha_mask.texture_descriptor.size.height as usize;
    let alpha_data = alpha_mask.data.as_deref()?;
    if aw == 0 || ah == 0 || alpha_data.len() < aw.saturating_mul(ah).saturating_mul(4) {
        return None;
    }

    let (w, h, base_rgba) = if let Some(b) = base
        && let Some(bd) = b.data.as_deref()
        && b.texture_descriptor.size.width > 0
        && b.texture_descriptor.size.height > 0
        && bd.len()
            >= (b.texture_descriptor.size.width as usize)
                .saturating_mul(b.texture_descriptor.size.height as usize)
                .saturating_mul(4)
    {
        (
            b.texture_descriptor.size.width as usize,
            b.texture_descriptor.size.height as usize,
            Some(bd),
        )
    } else {
        (aw, ah, None)
    };

    let mut out = vec![255_u8; w.saturating_mul(h).saturating_mul(4)];
    for y in 0..h {
        let ay = ((y as f64 + 0.5) * (ah as f64 / h as f64))
            .floor()
            .clamp(0.0, (ah - 1) as f64) as usize;
        for x in 0..w {
            let ax = ((x as f64 + 0.5) * (aw as f64 / w as f64))
                .floor()
                .clamp(0.0, (aw - 1) as f64) as usize;
            let a_off = (ay * aw + ax) * 4;
            let mask_r = f32::from(alpha_data[a_off]);
            let mask_g = f32::from(alpha_data[a_off + 1]);
            let mask_b = f32::from(alpha_data[a_off + 2]);
            let mask_a = f32::from(alpha_data[a_off + 3]);
            let luma = (0.2126 * mask_r + 0.7152 * mask_g + 0.0722 * mask_b).clamp(0.0, 255.0);
            let eff_mask = if mask_a < 254.0 {
                (luma * (mask_a / 255.0)).clamp(0.0, 255.0)
            } else {
                luma
            };
            let o_off = (y * w + x) * 4;
            if let Some(bd) = base_rgba {
                out[o_off] = bd[o_off];
                out[o_off + 1] = bd[o_off + 1];
                out[o_off + 2] = bd[o_off + 2];
                let combined_a = (f32::from(bd[o_off + 3]) * (eff_mask / 255.0))
                    .round()
                    .clamp(0.0, 255.0) as u8;
                out[o_off + 3] = combined_a;
            } else {
                out[o_off] = 255;
                out[o_off + 1] = 255;
                out[o_off + 2] = 255;
                out[o_off + 3] = eff_mask.round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    let mut img = Image::new(
        bevy::render::render_resource::Extent3d {
            width: w as u32,
            height: h as u32,
            depth_or_array_layers: 1,
        },
        bevy::render::render_resource::TextureDimension::D2,
        out,
        bevy::render::render_resource::TextureFormat::Rgba8UnormSrgb,
        bevy::asset::RenderAssetUsages::default(),
    );
    img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::Repeat,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    Some(img)
}

fn ensure_image_sampler_modes(
    imgs: &mut Assets<Image>,
    handle: &Handle<Image>,
    repeat_u: bool,
    repeat_v: bool,
) -> bool {
    let desired_u = if repeat_u {
        ImageAddressMode::Repeat
    } else {
        ImageAddressMode::ClampToEdge
    };
    let desired_v = if repeat_v {
        ImageAddressMode::Repeat
    } else {
        ImageAddressMode::ClampToEdge
    };
    let Some(img_ref) = imgs.get(handle) else {
        return false;
    };
    if matches!(
        &img_ref.sampler,
        ImageSampler::Descriptor(d)
            if d.address_mode_u == desired_u
                && d.address_mode_v == desired_v
                && d.mag_filter == ImageFilterMode::Linear
                && d.min_filter == ImageFilterMode::Linear
    ) {
        return true;
    }
    if img_ref.asset_usage == bevy::asset::RenderAssetUsages::RENDER_WORLD && img_ref.data.is_none()
    {
        return true;
    }
    if let Some(mut img) = imgs.get_mut(handle) {
        img.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
            address_mode_u: desired_u,
            address_mode_v: desired_v,
            mag_filter: ImageFilterMode::Linear,
            min_filter: ImageFilterMode::Linear,
            mipmap_filter: ImageFilterMode::Linear,
            ..ImageSamplerDescriptor::linear()
        });
        return true;
    }
    false
}

/// Polls [`crate::asset_hub::BinaryAssetHub`] to bind async-decoded plotting textures onto materials.
pub fn poll_plotting_material_textures(
    mut commands: Commands,
    binary_hub: Option<Res<crate::asset_hub::BinaryAssetHub>>,
    mut materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut images: Option<ResMut<Assets<Image>>>,
    mut query: Query<(
        Entity,
        &mut PendingPlottingMaterialTextures,
        Option<&mut UvScrollAnim>,
    )>,
) {
    let Some(hub) = binary_hub.as_deref() else {
        return;
    };
    let Some(mats) = materials.as_deref_mut() else {
        return;
    };
    for (entity, mut pending, mut uv_anim) in &mut query {
        if !pending.base_bound {
            if let Some(url) = pending.base_url.as_deref() {
                if let Some(tex) = hub.resolve_image(url, false) {
                    if let Some(imgs) = images.as_deref_mut() {
                        ensure_image_sampler_modes(imgs, &tex, pending.repeat_u, pending.repeat_v);
                    }
                    if let Some(mut mat) = mats.get_mut(&pending.material) {
                        mat.base_color_texture = Some(tex.clone());
                        mat.alpha_mode = AlphaMode::Blend;
                    }
                    if let Some(anim) = uv_anim.as_deref_mut() {
                        anim.repeat_textures.push(tex);
                        anim.use_procedural_fallback = false;
                    }
                    pending.base_bound = true;
                }
            } else {
                pending.base_bound = true;
            }
        }

        if !pending.emissive_bound {
            if let Some(url) = pending.emissive_url.as_deref() {
                if let Some(tex) = hub.resolve_image(url, false) {
                    if let Some(imgs) = images.as_deref_mut() {
                        ensure_image_sampler_modes(imgs, &tex, pending.repeat_u, pending.repeat_v);
                    }
                    if let Some(mut mat) = mats.get_mut(&pending.material) {
                        mat.emissive_texture = Some(tex.clone());
                        if mat.base_color_texture.is_none() && pending.base_url.is_none() {
                            mat.base_color_texture = Some(tex.clone());
                        }
                    }
                    if let Some(anim) = uv_anim.as_deref_mut() {
                        anim.repeat_textures.push(tex);
                        anim.use_procedural_fallback = false;
                    }
                    pending.emissive_bound = true;
                }
            } else {
                pending.emissive_bound = true;
            }
        }

        if !pending.alpha_bound {
            if let Some(url) = pending.alpha_url.as_deref() {
                if let Some(alpha_handle) = hub
                    .resolve_image(url, true)
                    .or_else(|| hub.resolve_image(url, false))
                {
                    let base_handle = pending
                        .base_url
                        .as_deref()
                        .and_then(|bu| hub.resolve_image(bu, false));
                    if pending.base_url.is_none() || base_handle.is_some() {
                        let composited = images.as_deref_mut().and_then(|imgs| {
                            let alpha_img = imgs.get(&alpha_handle)?.clone();
                            let base_img =
                                base_handle.as_ref().and_then(|bh| imgs.get(bh)).cloned();
                            let mut combined =
                                composite_alpha_mask_image(base_img.as_ref(), &alpha_img)?;
                            let mode_u = if pending.repeat_u {
                                ImageAddressMode::Repeat
                            } else {
                                ImageAddressMode::ClampToEdge
                            };
                            let mode_v = if pending.repeat_v {
                                ImageAddressMode::Repeat
                            } else {
                                ImageAddressMode::ClampToEdge
                            };
                            combined.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
                                address_mode_u: mode_u,
                                address_mode_v: mode_v,
                                mag_filter: ImageFilterMode::Linear,
                                min_filter: ImageFilterMode::Linear,
                                mipmap_filter: ImageFilterMode::Linear,
                                ..ImageSamplerDescriptor::linear()
                            });
                            Some(imgs.add(combined))
                        });
                        if let Some(masked_tex) = composited {
                            if let Some(mut mat) = mats.get_mut(&pending.material) {
                                mat.base_color_texture = Some(masked_tex.clone());
                                mat.alpha_mode = AlphaMode::Blend;
                            }
                            if let Some(anim) = uv_anim.as_deref_mut() {
                                anim.repeat_textures.push(masked_tex);
                                anim.use_procedural_fallback = false;
                            }
                            pending.alpha_bound = true;
                        }
                    }
                }
            } else {
                pending.alpha_bound = true;
            }
        }

        if !pending.rough_metal_bound {
            if let Some(url) = pending.rough_metal_url.as_deref() {
                if let Some(tex) = hub
                    .resolve_image(url, true)
                    .or_else(|| hub.resolve_image(url, false))
                {
                    if let Some(imgs) = images.as_deref_mut() {
                        ensure_image_sampler_modes(imgs, &tex, pending.repeat_u, pending.repeat_v);
                    }
                    if let Some(mut mat) = mats.get_mut(&pending.material) {
                        mat.metallic_roughness_texture = Some(tex.clone());
                    }
                    if let Some(anim) = uv_anim.as_deref_mut() {
                        anim.repeat_textures.push(tex);
                    }
                    pending.rough_metal_bound = true;
                }
            } else {
                pending.rough_metal_bound = true;
            }
        }

        if !pending.normal_bound {
            if let Some(url) = pending.normal_url.as_deref() {
                if let Some(tex) = hub
                    .resolve_image(url, true)
                    .or_else(|| hub.resolve_image(url, false))
                {
                    if let Some(imgs) = images.as_deref_mut() {
                        ensure_image_sampler_modes(imgs, &tex, pending.repeat_u, pending.repeat_v);
                    }
                    if let Some(mut mat) = mats.get_mut(&pending.material) {
                        mat.normal_map_texture = Some(tex.clone());
                    }
                    if let Some(anim) = uv_anim.as_deref_mut() {
                        anim.repeat_textures.push(tex);
                    }
                    pending.normal_bound = true;
                }
            } else {
                pending.normal_bound = true;
            }
        }

        if pending.base_bound
            && pending.emissive_bound
            && pending.alpha_bound
            && pending.rough_metal_bound
            && pending.normal_bound
        {
            commands
                .entity(entity)
                .remove::<PendingPlottingMaterialTextures>();
        }
    }
}

/// Installs the 3D plotting subsystem plugin (`F13`, `E8`, `E10`, `DTEV` triggers).
pub struct PlottingPlugin;

impl Plugin for PlottingPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<PlottingDiagnostics>()
            .init_resource::<markers::MarkerRuntimeState>()
            .init_resource::<video_fusion::VideoFusionRegistry>()
            .init_resource::<triggers::TriggerRuntimeState>()
            .add_observer(markers::on_marker_gltf_world_instance_ready)
            .add_systems(
                Update,
                (
                    flush_pending_plotting_diagnostics
                        .before(markers::step_marker_animations_and_billboards),
                    poll_plotting_material_textures.before(step_plotting_uv_scrolls),
                    step_plotting_uv_scrolls,
                    flyline_fence::step_flyline_endpoint_pulses,
                    step_plotting_lod_culling
                        .before(markers::step_marker_animations_and_billboards),
                    markers::poll_marker_gltf_bodies,
                    markers::poll_marker_body_textures,
                    markers::step_marker_animations_and_billboards,
                    markers::step_marker_auto_select
                        .after(markers::step_marker_animations_and_billboards),
                    video_fusion::sync_video_fusion_textures,
                    military_plot::step_military_plot_animations,
                    triggers::step_plotting_triggers
                        .after(markers::step_marker_animations_and_billboards),
                    triggers::step_camera_enter_volumes.after(triggers::step_plotting_triggers),
                ),
            );
    }
}

/// Constructs a reusable `lyon_tessellation::FillTessellator` for 3D polygons, fences, and military symbols.
#[must_use]
pub fn new_fill_tessellator() -> FillTessellator {
    FillTessellator::new()
}

#[inline]
fn is_marker_v2_kit(kit: &str) -> bool {
    matches!(kit, "marker-v2" | "data-marker-v2")
}

#[inline]
fn is_linear_or_poly_delegated_kit(kit: &str) -> bool {
    matches!(
        kit,
        "fence"
            | "electronic-fence"
            | "tube-marker"
            | "data-tube-marker"
            | "light-trail"
            | "polygon"
    )
}

#[inline]
fn is_delegated_kit_piece_type(kit: &str) -> bool {
    is_marker_v2_kit(kit)
        || is_linear_or_poly_delegated_kit(kit)
        || matches!(
            kit,
            "flyline" | "fusion-v2" | "data-fusion-v2" | "plane-video-fusion"
        )
}

/// Pre-indexed O(N) lookup table equivalent to repeated calls to [`is_delegated_plotting_child`]
/// across every node in a `TwinSceneDocument`.
pub(crate) struct DelegatedPlottingMap {
    by_index: Vec<Option<bool>>,
}

impl DelegatedPlottingMap {
    #[must_use]
    pub(crate) fn new(all_nodes: &[TwinSceneNode]) -> Self {
        let has_candidate = all_nodes.iter().any(|n| {
            n.parent_id.is_some()
                && prop_str(n, &["kitPieceType"]).is_some_and(is_delegated_kit_piece_type)
        });
        if !has_candidate {
            return Self {
                by_index: Vec::new(),
            };
        }

        let mut parent_kind_by_id: HashMap<&str, TwinNodeKind> =
            HashMap::with_capacity(all_nodes.len());
        let mut marker_v2_counts: HashMap<&str, usize> = HashMap::new();
        let mut first_visible_linear_id: HashMap<&str, &str> = HashMap::new();

        for n in all_nodes {
            if !n.id.is_empty() {
                parent_kind_by_id.entry(n.id.as_str()).or_insert(n.kind);
            }
            let Some(pid) = n.parent_id.as_deref() else {
                continue;
            };
            let Some(kit) = prop_str(n, &["kitPieceType"]) else {
                continue;
            };
            if is_marker_v2_kit(kit) {
                *marker_v2_counts.entry(pid).or_insert(0) += 1;
            } else if n.visible && is_linear_or_poly_delegated_kit(kit) {
                first_visible_linear_id.entry(pid).or_insert(n.id.as_str());
            }
        }

        let mut by_index = Vec::with_capacity(all_nodes.len());
        for node in all_nodes {
            let entry = (|| -> Option<bool> {
                let parent_id = node.parent_id.as_deref()?;
                let kit =
                    prop_str(node, &["kitPieceType"]).filter(|k| is_delegated_kit_piece_type(k))?;
                let parent_kind = *parent_kind_by_id.get(parent_id)?;
                if is_marker_v2_kit(kit) {
                    return (parent_kind == TwinNodeKind::Marker)
                        .then(|| marker_v2_counts.get(parent_id).copied().unwrap_or(0) > 1);
                }
                if kit == "flyline" {
                    return (parent_kind == TwinNodeKind::Flyline).then_some(false);
                }
                if matches!(kit, "fusion-v2" | "data-fusion-v2" | "plane-video-fusion") {
                    return (parent_kind == TwinNodeKind::VideoFusion).then_some(false);
                }
                if is_linear_or_poly_delegated_kit(kit) {
                    if prop_bool(node, &["__renderedByManager"], false) {
                        return Some(false);
                    }
                    if first_visible_linear_id.get(parent_id).copied() == Some(node.id.as_str())
                        && matches!(
                            parent_kind,
                            TwinNodeKind::Fence
                                | TwinNodeKind::Pipeline
                                | TwinNodeKind::Streamer
                                | TwinNodeKind::Polygon
                        )
                    {
                        return Some(false);
                    }
                }
                None
            })();
            by_index.push(entry);
        }

        Self { by_index }
    }

    #[inline]
    #[must_use]
    pub(crate) fn get(&self, idx: usize) -> Option<bool> {
        self.by_index.get(idx).copied().flatten()
    }
}

/// Returns `true` when `node` is a child plotting piece whose geometry is already rendered by its
/// parent manager node (preventing untextured duplicate meshes and z-fighting).
pub(crate) fn is_delegated_plotting_child(
    node: &TwinSceneNode,
    all_nodes: &[TwinSceneNode],
) -> Option<bool> {
    let parent_id = node.parent_id.as_deref()?;
    let kit = prop_str(node, &["kitPieceType"]).filter(|k| is_delegated_kit_piece_type(k))?;
    let parent = all_nodes.iter().find(|n| n.id == parent_id)?;
    match kit {
        kit if is_marker_v2_kit(kit) => {
            let sibling_count = all_nodes
                .iter()
                .filter(|n| {
                    n.parent_id.as_deref() == Some(parent_id)
                        && prop_str(n, &["kitPieceType"]).is_some_and(is_marker_v2_kit)
                })
                .count();
            // Return Some(register_individual_pick_bounds): register per-marker bounds only when 2+ siblings exist.
            if parent.kind == TwinNodeKind::Marker {
                return Some(sibling_count > 1);
            }
        }
        "flyline" => {
            if parent.kind == TwinNodeKind::Flyline {
                return Some(false);
            }
        }
        "fusion-v2" | "data-fusion-v2" | "plane-video-fusion" => {
            if parent.kind == TwinNodeKind::VideoFusion {
                return Some(false);
            }
        }
        kit if is_linear_or_poly_delegated_kit(kit) => {
            if prop_bool(node, &["__renderedByManager"], false) {
                return Some(false);
            }
            let first_visible_child = all_nodes.iter().find(|n| {
                n.parent_id.as_deref() == Some(parent_id)
                    && n.visible
                    && prop_str(n, &["kitPieceType"]).is_some_and(is_linear_or_poly_delegated_kit)
            });
            if first_visible_child.is_some_and(|first| first.id == node.id)
                && matches!(
                    parent.kind,
                    TwinNodeKind::Fence
                        | TwinNodeKind::Pipeline
                        | TwinNodeKind::Streamer
                        | TwinNodeKind::Polygon
                )
            {
                return Some(false);
            }
        }
        _ => {}
    }
    None
}

/// Spawns a 3D plotting node (`Marker`..`MilitaryPlot`) into Bevy ECS and registers it in `NodeVisualRegistry`.
pub fn spawn_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    if let Some(register_child_bounds) = is_delegated_plotting_child(ctx.node, &ctx.twin_doc.nodes)
    {
        let _root = spawn_plotting_root(ctx);
        if register_child_bounds {
            let local_bounds = NodeWorldBounds {
                center: [0.0, 0.8, 0.0],
                size: [1.3, 1.8, 1.3],
            };
            ctx.visual_registry.set_world_bounds(
                ctx.slot,
                &ctx.node.id,
                transform_bounds_to_world(local_bounds, &ctx.world_transform),
            );
        } else {
            // Tiny non-interfering bounds so 3D raycast selects the styled parent manager directly.
            ctx.visual_registry.set_world_bounds(
                ctx.slot,
                &ctx.node.id,
                NodeWorldBounds {
                    center: [0.0, -10_000.0, 0.0],
                    size: [0.001, 0.001, 0.001],
                },
            );
        }
        return NodeSpawnOutcome::Handled;
    }

    match ctx.node.kind {
        TwinNodeKind::Marker => {
            markers::spawn_marker_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Flyline => {
            flyline_fence::spawn_flyline_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Fence => {
            flyline_fence::spawn_fence_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Pipeline => {
            pipeline_streamer::spawn_pipeline_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Streamer => {
            pipeline_streamer::spawn_streamer_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Polygon => {
            pipeline_streamer::spawn_polygon_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::Heatmap => {
            heatmap_bar::spawn_heatmap_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::VideoFusion => {
            video_fusion::spawn_video_fusion_node(ctx);
            NodeSpawnOutcome::Handled
        }
        TwinNodeKind::MilitaryPlot => {
            military_plot::spawn_military_plot_node(ctx);
            NodeSpawnOutcome::Handled
        }
        _ => NodeSpawnOutcome::FallbackProxy,
    }
}

/// Parses a coordinate string (`"x,y,z"` or `"lon，lat，alt"`), normalizing Chinese commas (`，`, U+FF0C).
///
/// Returns `(coords, had_chinese_comma)` when at least 2 finite coordinates parse cleanly.
#[must_use]
pub fn parse_coord_str_e8(raw: &str) -> Option<([f64; 3], bool)> {
    let had_chinese_comma = raw.contains('\u{ff0c}');
    let normalized = raw.replace('\u{ff0c}', ",");
    let trimmed = normalized
        .trim()
        .trim_start_matches(['[', '('])
        .trim_end_matches([']', ')']);
    let mut vals = [0.0_f64; 3];
    let mut count = 0_usize;
    for part in trimmed.split([',', ';']).flat_map(|s| s.split_whitespace()) {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let Ok(num) = token.parse::<f64>() else {
            return None;
        };
        if !num.is_finite() {
            return None;
        }
        if count < 3 {
            vals[count] = num;
            count += 1;
        }
    }
    if count >= 2 {
        Some((vals, had_chinese_comma))
    } else {
        None
    }
}

pub(crate) use crate::node_props::{prop_bool, prop_f32, prop_str};

/// Looks up a 2D vector property from `node.extra_props`, reporting whether E8 Chinese comma
/// normalization occurred.
#[must_use]
pub(crate) fn prop_vec2_e8(
    node: &TwinSceneNode,
    keys: &[&str],
    default_val: [f32; 2],
) -> ([f32; 2], bool) {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                TwinPropValue::Vec3(v) if v[0].is_finite() && v[1].is_finite() => {
                    return ([v[0], v[1]], false);
                }
                TwinPropValue::FloatList(vals)
                    if vals.len() >= 2
                        && (vals[0] as f32).is_finite()
                        && (vals[1] as f32).is_finite() =>
                {
                    return ([vals[0] as f32, vals[1] as f32], false);
                }
                TwinPropValue::Str(s) => {
                    if let Some((coords, had_cc)) = parse_coord_str_e8(s) {
                        return ([coords[0] as f32, coords[1] as f32], had_cc);
                    }
                }
                _ => {}
            }
        }
    }
    (default_val, false)
}

/// Looks up a 3D vector property from `node.extra_props`, normalizing E8 Chinese commas.
#[must_use]
pub(crate) fn prop_vec3(
    node: &TwinSceneNode,
    keys: &[&str],
    default_val: [f32; 3],
) -> ([f32; 3], bool) {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                TwinPropValue::Vec3(v) if v.iter().all(|c| c.is_finite()) => return (*v, false),
                TwinPropValue::Str(s) => {
                    if let Some((coords, had_cc)) = parse_coord_str_e8(s) {
                        return (
                            [coords[0] as f32, coords[1] as f32, coords[2] as f32],
                            had_cc,
                        );
                    }
                }
                _ => {}
            }
        }
    }
    (default_val, false)
}

/// Looks up a string list property from `node.extra_props`.
#[must_use]
pub(crate) fn prop_str_list(node: &TwinSceneNode, keys: &[&str]) -> Vec<String> {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                TwinPropValue::StrList(list) if !list.is_empty() => return list.clone(),
                TwinPropValue::Str(s) if !s.trim().is_empty() => {
                    return s
                        .replace('\u{ff0c}', ",")
                        .split(',')
                        .map(str::trim)
                        .filter(|p| !p.is_empty())
                        .map(str::to_owned)
                        .collect();
                }
                _ => {}
            }
        }
    }
    Vec::new()
}

/// Parses a list of 3D points from `extra_props` (`StrList` of `"x,y,z"` or pipe-delimited string),
/// optionally converting `(lon, lat, alt)` coordinates into scene ENU space.
#[must_use]
pub(crate) fn prop_points_vec3(
    node: &TwinSceneNode,
    keys: &[&str],
    origin: &TwinWorldOriginSettings,
    use_geo: bool,
) -> (Vec<Vec3>, bool) {
    let origin_llh = resolve_world_origin_llh(origin);
    let mut had_chinese_comma = false;
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            let mut out = Vec::new();
            match val {
                TwinPropValue::StrList(items) => {
                    for item in items {
                        if let Some((coords, cc)) = parse_coord_str_e8(item) {
                            had_chinese_comma |= cc;
                            out.push(coord_to_vec3(coords, origin_llh, use_geo));
                        }
                    }
                }
                TwinPropValue::Str(s) => {
                    for seg in s.split('|') {
                        if let Some((coords, cc)) = parse_coord_str_e8(seg) {
                            had_chinese_comma |= cc;
                            out.push(coord_to_vec3(coords, origin_llh, use_geo));
                        }
                    }
                }
                _ => {}
            }
            if !out.is_empty() {
                return (out, had_chinese_comma);
            }
        }
    }
    (Vec::new(), had_chinese_comma)
}

#[inline]
#[must_use]
pub(crate) fn coord_to_vec3(coords: [f64; 3], origin_llh: [f64; 3], use_geo: bool) -> Vec3 {
    if use_geo {
        enu_offset_vec3(
            coords[0],
            coords[1],
            coords[2],
            origin_llh[0],
            origin_llh[1],
            origin_llh[2],
        )
    } else {
        Vec3::new(coords[0] as f32, coords[1] as f32, coords[2] as f32)
    }
}

/// Parses a CSS/hex color string and multiplies alpha by `opacity`.
#[must_use]
pub(crate) fn resolve_color_with_alpha(hex: &str, fallback: Color, opacity: f32) -> Color {
    let base = parse_hex_color(hex).unwrap_or(fallback);
    let mut srgba = base.to_srgba();
    let op = finite_clamp(opacity, 1.0, 0.0, 1.0);
    srgba.alpha = finite_clamp(srgba.alpha * op, 1.0, 0.0, 1.0);
    Color::srgba(srgba.red, srgba.green, srgba.blue, srgba.alpha)
}

/// Parses either a plain hex color (`"#00e1ff"`, `"#3176dd00"`) or ShanHaiBi's weighted gradient
/// stop string (`"0.135|#23fbfbbd"`, `"0.5|#00d9ff00"`), returning `(optional_stop, linear_rgba)`.
#[must_use]
pub(crate) fn parse_gradient_stop_entry(raw: &str) -> Option<(Option<f32>, LinearRgba)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((stop_part, hex_part)) = trimmed.split_once('|') {
        let stop = stop_part
            .trim()
            .parse::<f32>()
            .ok()
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 1.0));
        let col = parse_hex_color(hex_part.trim())?.to_linear();
        Some((stop, col))
    } else {
        let col = parse_hex_color(trimmed)?.to_linear();
        Some((None, col))
    }
}

/// Parses a slice of gradient color strings (with or without `"pos|"` stop prefixes) into a sorted
/// list of `(stop_0_to_1, LinearRgba)` pairs.
#[must_use]
pub(crate) fn parse_weighted_gradient_stops(
    entries: &[String],
    fallback: &[(f32, LinearRgba)],
) -> Vec<(f32, LinearRgba)> {
    let parsed: Vec<(Option<f32>, LinearRgba)> = entries
        .iter()
        .filter_map(|s| parse_gradient_stop_entry(s))
        .collect();
    if parsed.is_empty() {
        return fallback.to_vec();
    }
    let total = parsed.len();
    let mut out: Vec<(f32, LinearRgba)> = parsed
        .into_iter()
        .enumerate()
        .map(|(i, (opt_t, col))| {
            let default_t = if total <= 1 {
                0.0
            } else {
                i as f32 / (total - 1) as f32
            };
            (opt_t.unwrap_or(default_t), col)
        })
        .collect();
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out
}

/// Samples a sorted `(stop, LinearRgba)` list at `t` in `[0.0, 1.0]` with exact alpha preservation.
#[must_use]
pub(crate) fn sample_weighted_gradient(stops: &[(f32, LinearRgba)], t: f32) -> [f32; 4] {
    if stops.is_empty() {
        return [0.22, 0.85, 1.0, 1.0];
    }
    let clamped = finite_clamp(t, 0.0, 0.0, 1.0);
    if clamped <= stops[0].0 || stops.len() == 1 {
        let c = stops[0].1;
        return [c.red, c.green, c.blue, c.alpha];
    }
    let last = stops[stops.len() - 1];
    if clamped >= last.0 {
        return [last.1.red, last.1.green, last.1.blue, last.1.alpha];
    }
    for pair in stops.windows(2) {
        let (t0, a) = pair[0];
        let (t1, b) = pair[1];
        if clamped >= t0 && clamped <= t1 {
            let span = (t1 - t0).max(1e-5);
            let frac = ((clamped - t0) / span).clamp(0.0, 1.0);
            return [
                a.red + (b.red - a.red) * frac,
                a.green + (b.green - a.green) * frac,
                a.blue + (b.blue - a.blue) * frac,
                a.alpha + (b.alpha - a.alpha) * frac,
            ];
        }
    }
    [last.1.red, last.1.green, last.1.blue, last.1.alpha]
}

/// Computes an axis-aligned bounding box around `points`, padded by `pad` on each axis.
#[must_use]
pub(crate) fn compute_points_bounds(points: &[Vec3], pad: f32) -> NodeWorldBounds {
    if points.is_empty() {
        let extent = pad.max(0.2);
        return NodeWorldBounds {
            center: [0.0, 0.0, 0.0],
            size: [extent, extent, extent],
        };
    }
    let mut min_p = Vec3::splat(f32::INFINITY);
    let mut max_p = Vec3::splat(f32::NEG_INFINITY);
    for &p in points {
        if p.is_finite() {
            min_p = min_p.min(p);
            max_p = max_p.max(p);
        }
    }
    if !min_p.is_finite() || !max_p.is_finite() {
        let extent = pad.max(0.2);
        return NodeWorldBounds {
            center: [0.0, 0.0, 0.0],
            size: [extent, extent, extent],
        };
    }
    let pad_v = Vec3::splat(pad.max(0.0));
    min_p -= pad_v;
    max_p += pad_v;
    let center = (min_p + max_p) * 0.5;
    let size = (max_p - min_p).max(Vec3::splat(0.2));
    NodeWorldBounds {
        center: center.into(),
        size: size.into(),
    }
}

/// Transforms local bounds into world space using `world_transform`.
#[must_use]
pub(crate) fn transform_bounds_to_world(
    local: NodeWorldBounds,
    world_transform: &Transform,
) -> NodeWorldBounds {
    let lc = Vec3::from_array(local.center);
    let lh = Vec3::from_array(local.size) * 0.5;
    let mut min_w = Vec3::splat(f32::INFINITY);
    let mut max_w = Vec3::splat(f32::NEG_INFINITY);
    for sx in [-1.0_f32, 1.0] {
        for sy in [-1.0_f32, 1.0] {
            for sz in [-1.0_f32, 1.0] {
                let corner = lc + Vec3::new(sx * lh.x, sy * lh.y, sz * lh.z);
                let wc = world_transform.transform_point(corner);
                if wc.is_finite() {
                    min_w = min_w.min(wc);
                    max_w = max_w.max(wc);
                }
            }
        }
    }
    if !min_w.is_finite() || !max_w.is_finite() {
        return NodeWorldBounds {
            center: world_transform.translation.into(),
            size: [0.5, 0.5, 0.5],
        };
    }
    NodeWorldBounds {
        center: ((min_w + max_w) * 0.5).into(),
        size: (max_w - min_w).max(Vec3::splat(0.2)).into(),
    }
}

fn plotting_extra_bool(node: &digitaltwin_scene::TwinSceneNode, keys: &[&str]) -> bool {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(digitaltwin_scene::TwinPropValue::Bool(b)) => return *b,
            Some(digitaltwin_scene::TwinPropValue::Int(i)) => return *i != 0,
            Some(digitaltwin_scene::TwinPropValue::Str(s)) => {
                let norm = s.trim().to_ascii_lowercase();
                if matches!(norm.as_str(), "true" | "1") {
                    return true;
                }
                if matches!(norm.as_str(), "false" | "0") {
                    return false;
                }
            }
            _ => {}
        }
    }
    false
}

fn plotting_extra_str(node: &digitaltwin_scene::TwinSceneNode, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(digitaltwin_scene::TwinPropValue::Str(s)) = node.extra_props.get(*key) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

/// Attaches [`triggers::PlottingTriggerTarget`], [`triggers::CameraEnterVolume`], and
/// `NoFrustumCulling` onto an entity based on `distance_check`, `frustum_check`, and
/// `空间位置检测` flags on `node`.
pub fn attach_trigger_target_if_needed(
    ecmd: &mut EntityCommands<'_>,
    slot: usize,
    layer_id: &str,
    node: &digitaltwin_scene::TwinSceneNode,
) {
    if plotting_extra_bool(
        node,
        &[
            "always-select-as-active-mesh",
            "alwaysSelectAsActiveMesh",
            "always-render",
            "alwaysRender",
            "disableFrustumCulling",
        ],
    ) {
        ecmd.insert(bevy::camera::visibility::NoFrustumCulling);
    }

    if plotting_extra_bool(node, &["camera-enter-check", "cameraEnterCheck"])
        || (matches!(
            node.kind,
            TwinNodeKind::Water
                | TwinNodeKind::ShallowWater
                | TwinNodeKind::Terrain
                | TwinNodeKind::MaterialBrush
        ) && plotting_extra_bool(node, &["room"]))
    {
        ecmd.insert(triggers::CameraEnterVolume {
            slot,
            node_id: node.id.clone(),
            hide_inside_when_outside: plotting_extra_bool(
                node,
                &["hide-inside-when-outside", "hideInsideWhenOutside"],
            ),
            hide_outside_when_inside: plotting_extra_bool(
                node,
                &["hide-outside-when-inside", "hideOutsideWhenInside"],
            ),
        });
    }

    let dc_enabled = node.distance_check.as_ref().is_some_and(|d| d.enabled);
    let kit_piece_type = plotting_extra_str(node, &["kitPieceType"]);
    let frustum_allowed = matches!(
        node.kind,
        TwinNodeKind::Primitive
            | TwinNodeKind::Water
            | TwinNodeKind::ShallowWater
            | TwinNodeKind::Terrain
            | TwinNodeKind::MaterialBrush
    ) || matches!(
        kit_piece_type.as_deref(),
        Some("transform-node" | "mesh" | "water-producer" | "model-piece-v2" | "map3d-group")
    ) || (node.kind == TwinNodeKind::GltfModel
        && plotting_extra_bool(node, &["isMap3d"]))
        || (node.kind == TwinNodeKind::TransformGroup
            && plotting_extra_bool(node, &["isMap3dChild"]));
    let frustum_enabled = node.frustum_check && frustum_allowed;
    if dc_enabled || frustum_enabled {
        let (near_m, far_m, distance_target_id) = node.distance_check.as_ref().map_or_else(
            || (20.0, 120.0, None),
            |d| (d.near_m, d.far_m, d.camera_id.clone()),
        );
        let frustum_camera_id = plotting_extra_str(
            node,
            &[
                "check-frustum-camera",
                "frustumCameraId",
                "checkFrustumCamera",
            ],
        );
        ecmd.insert(triggers::PlottingTriggerTarget {
            slot,
            node_id: node.id.clone(),
            layer_id: layer_id.to_owned(),
            distance_enabled: dc_enabled,
            near_m,
            far_m,
            distance_target_id,
            frustum_enabled,
            frustum_camera_id,
        });
    }
}

/// Spawns a plotting root hierarchy container and registers it in `NodeVisualRegistry`.
pub(crate) fn spawn_plotting_root(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> Entity {
    let mut ecmd = ctx.commands.spawn((
        ctx.local_transform,
        Visibility::Inherited,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let root = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, root);
    root
}

/// Attaches shadow suppression flags matching `should_suppress_shadow_casting`.
pub(crate) fn apply_shadow_flags(
    ecmd: &mut EntityCommands,
    node: &TwinSceneNode,
    force_no_cast: bool,
) {
    if force_no_cast || should_suppress_shadow_casting(node) {
        ecmd.insert(NotShadowCaster);
    }
    if !node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
}

/// Resolves the slot index (`0..31`) from an entity's optional [`RenderLayers`].
///
/// Returns `Some(0)` when `RenderLayers` is absent (Bevy default layer `0`) and `None` when a
/// [`RenderLayers`] component is present with no bit in `0..32` set (such as `RenderLayers::none()`
/// on `Camera2d`).
#[must_use]
pub(crate) fn slot_from_render_layers(layers: Option<&RenderLayers>) -> Option<usize> {
    let Some(layers) = layers else {
        return Some(0);
    };
    (0..32_usize).find(|&slot| layers.intersects(&RenderLayers::layer(slot)))
}

/// Builds a tileable `64x64` procedural gradient/pulse RGBA8 texture for UV-scrolled plotting
/// meshes (`Flyline`, `Fence`, `Pipeline`, `Streamer`) when no custom URL texture is configured.
#[must_use]
pub(crate) fn build_procedural_scroll_pulse_image() -> Image {
    const SIZE: u32 = 64;
    let mut data = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        let v = (y as f32 + 0.5) / SIZE as f32;
        for x in 0..SIZE {
            let u = (x as f32 + 0.5) / SIZE as f32;
            let wave = ((u * 2.0 + v) * std::f32::consts::TAU).sin() * 0.5 + 0.5;
            let pulse = 0.25 + 0.75 * wave * wave;
            let rgb = (pulse * 255.0).round().clamp(0.0, 255.0) as u8;
            let alpha = ((0.35 + 0.65 * pulse) * 255.0).round().clamp(0.0, 255.0) as u8;
            data.extend_from_slice(&[rgb, rgb, rgb, alpha]);
        }
    }
    let mut image = Image::new(
        Extent3d {
            width: SIZE,
            height: SIZE,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
    );
    image.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::Repeat,
        mag_filter: ImageFilterMode::Linear,
        min_filter: ImageFilterMode::Linear,
        mipmap_filter: ImageFilterMode::Linear,
        ..ImageSamplerDescriptor::linear()
    });
    image
}

/// Updates [`StandardMaterial::uv_transform`], repeat samplers, and night-only emissive gating.
pub fn step_plotting_uv_scrolls(
    time: Res<Time>,
    clock: Option<Res<SceneRuntimeClock>>,
    mut materials: Option<ResMut<Assets<StandardMaterial>>>,
    mut images: Option<ResMut<Assets<Image>>>,
    mut fallback_tex: Local<Option<Handle<Image>>>,
    mut anims: Query<&mut UvScrollAnim>,
) {
    let dt = time.delta_secs();
    let mut applied_handles: HashSet<AssetId<Image>> = HashSet::new();

    for mut anim in &mut anims {
        if anim.pending_procedural_image.is_some()
            && let Some(mats) = materials.as_deref_mut()
            && let Some(imgs) = images.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&anim.material)
            && let Some(proc_img) = anim.pending_procedural_image.take()
        {
            let handle = imgs.add(proc_img);
            mat.base_color_texture = Some(handle.clone());
            mat.emissive_texture = Some(handle.clone());
            anim.repeat_textures.push(handle);
            anim.samplers_applied = false;
        }

        if anim.use_procedural_fallback
            && let Some(mats) = materials.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&anim.material)
        {
            if mat.base_color_texture.is_none() && mat.emissive_texture.is_none() {
                if let Some(imgs) = images.as_deref_mut() {
                    let handle = fallback_tex
                        .get_or_insert_with(|| imgs.add(build_procedural_scroll_pulse_image()))
                        .clone();
                    mat.base_color_texture = Some(handle.clone());
                    mat.emissive_texture = Some(handle.clone());
                    anim.repeat_textures.push(handle);
                    anim.samplers_applied = false;
                    anim.use_procedural_fallback = false;
                }
            } else {
                anim.use_procedural_fallback = false;
            }
        }

        if !anim.samplers_applied
            && let Some(imgs) = images.as_deref_mut()
        {
            let mut all_ready = !anim.repeat_textures.is_empty();
            for handle in &anim.repeat_textures {
                if applied_handles.contains(&handle.id()) {
                    continue;
                }
                if ensure_image_sampler_modes(imgs, handle, true, true) {
                    applied_handles.insert(handle.id());
                } else {
                    all_ready = false;
                }
            }
            if all_ready {
                anim.samplers_applied = true;
            }
        }

        if dt.is_finite() && dt > 0.0 {
            anim.offset.x = (anim.offset.x + anim.speed.x * dt).rem_euclid(1.0);
            anim.offset.y = (anim.offset.y + anim.speed.y * dt).rem_euclid(1.0);
        }

        if let Some(mats) = materials.as_deref_mut()
            && let Some(mut mat) = mats.get_mut(&anim.material)
        {
            let sx = mat.uv_transform.matrix2.x_axis.length().max(1e-4);
            let sy = mat.uv_transform.matrix2.y_axis.length().max(1e-4);
            mat.uv_transform =
                Affine2::from_scale_angle_translation(Vec2::new(sx, sy), 0.0, anim.offset);
            if anim.emissive_at_night {
                let night = clock.as_deref().is_some_and(|c| c.is_night(anim.slot));
                mat.emissive = if night {
                    anim.base_emissive
                } else {
                    LinearRgba::BLACK
                };
            }
        }
    }
}

/// Evaluates camera-distance LOD visibility for entities carrying [`PlottingLodCull`].
pub fn step_plotting_lod_culling(
    cameras: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut targets: Query<(&PlottingLodCull, &mut Visibility)>,
) {
    let mut slot_cam_positions: [Option<Vec3>; 32] = [None; 32];
    for (cam, cam_tf, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        let Some(slot) = slot_from_render_layers(layers) else {
            continue;
        };
        if slot < slot_cam_positions.len() && slot_cam_positions[slot].is_none() {
            let pos = cam_tf.translation();
            if pos.is_finite() {
                slot_cam_positions[slot] = Some(pos);
            }
        }
    }

    for (lod, mut vis) in &mut targets {
        let Some(cam_pos) = slot_cam_positions.get(lod.slot).copied().flatten() else {
            continue;
        };
        if !lod.world_center.is_finite() {
            continue;
        }
        let dist = cam_pos.distance(lod.world_center);
        let within_min =
            !lod.min_distance.is_finite() || lod.min_distance <= 0.0 || dist >= lod.min_distance;
        let within_max =
            !lod.max_distance.is_finite() || lod.max_distance <= 0.0 || dist <= lod.max_distance;
        let next = if within_min && within_max {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        if *vis != next {
            *vis = next;
        }
    }
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use super::*;
    use bevy::{
        camera::{CameraProjection, visibility::RenderLayers},
        ecs::system::RunSystemOnce,
        mesh::PrimitiveTopology,
    };
    use digitaltwin_protocol::CanvasEvent;
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode,
        SceneView, TwinAutoSelectMode, TwinDistanceCheck, TwinFlylinePair, TwinHeatmapMode,
        TwinHeatmapPoint, TwinLight3dMode, TwinMarkerItem, TwinMarkerState, TwinMaterialDef,
        TwinNodePayload, TwinPbrMaterialConfig, TwinSceneDocument, TwinStreamerDirection,
        TwinVideoFusionKind, ZoomMode,
    };

    use crate::{
        env::{LocalizedCloudMaterial, SlotSurfaceModifiers},
        events3d::Pending3dEvents,
        postfx::{Light3dRuntimeState, SceneRuntimeClock},
        registry::NodeVisualRegistry,
        scene3d::{
            Scene3dSyncContext, SyncedRevisions, TwinSceneEntity, sync_slot_3d_with_context,
        },
        surface::TwinSurfaceState,
    };

    #[test]
    fn e8_chinese_comma_normalization_parses_coordinates() {
        let (coords, had_cc) =
            parse_coord_str_e8("120.15\u{ff0c}30.28\u{ff0c}12.5").expect("parse chinese comma");
        assert!(had_cc);
        assert!((coords[0] - 120.15).abs() < 1e-6);
        assert!((coords[1] - 30.28).abs() < 1e-6);
        assert!((coords[2] - 12.5).abs() < 1e-6);

        let (ascii_coords, ascii_cc) = parse_coord_str_e8("10, 20").expect("parse ascii");
        assert!(!ascii_cc);
        assert_eq!(ascii_coords, [10.0, 20.0, 0.0]);
    }

    #[test]
    fn e8_duplicate_marker_keys_are_disambiguated_with_diagnostics() {
        let items = vec![
            TwinMarkerItem {
                key: "sensor-a".into(),
                name: "A1".into(),
                ..Default::default()
            },
            TwinMarkerItem {
                key: "sensor-a".into(),
                name: "A2".into(),
                ..Default::default()
            },
            TwinMarkerItem {
                key: String::new(),
                name: "A3".into(),
                ..Default::default()
            },
        ];
        let validated = markers::deduplicate_marker_keys(&items, 0, "mk-node");
        assert_eq!(validated.items[0].key, "sensor-a");
        assert_eq!(validated.items[1].key, "sensor-a#2");
        assert_eq!(validated.items[2].key, "mk-node-item-3");
        assert_eq!(validated.diagnostics.len(), 1);
        assert_eq!(
            validated.diagnostics[0].code,
            PlottingDiagnosticCode::DuplicateMarkerKey
        );
    }

    #[test]
    fn marker_click_and_towards_to_earth_behavior() {
        let mut cluster = markers::MarkerClusterState {
            slot: 0,
            node_id: "mk-1".into(),
            marker_key: "mk".into(),
            item_keys: vec!["k1".into(), "k2".into()],
            item_world_positions: HashMap::new(),
            prev_item_local_positions: HashMap::new(),
            selected_keys: Vec::new(),
            hovered_key: None,
            simultaneous_select: false,
            click_to_deselect: true,
            hide_unselected_on_select: true,
            disable_click: false,
            auto_select: TwinAutoSelectMode::None,
            carousel_interval_sec: 5.0,
            carousel_elapsed_sec: 0.0,
            carousel_cursor: 0,
            auto_select_distance_m: 30.0,
            pause_on_hover: true,
            surface_sync_rev: 0,
        };
        let (sel1, desel1) = markers::apply_marker_click(&mut cluster, "k1");
        assert!(sel1 && desel1.is_empty());
        let (sel2, desel2) = markers::apply_marker_click(&mut cluster, "k2");
        assert!(sel2 && desel2 == vec!["k1".to_owned()]);
        let (sel3, desel3) = markers::apply_marker_click(&mut cluster, "k2");
        assert!(!sel3 && desel3 == vec!["k2".to_owned()]);

        let rot =
            markers::orientation_towards_earth(Vec3::new(100_000.0, 0.0, 0.0), Quat::IDENTITY);
        let up = rot * Vec3::Y;
        assert!(up.x > 0.01 && up.y > 0.99);
    }

    #[test]
    fn all_9_plotting_node_kinds_spawn_without_fallback_under_light3d_e10() {
        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.scene_settings.light3d.mode = TwinLight3dMode::On;
        twin_doc.materials.push(TwinMaterialDef {
            id: "mat-recv".into(),
            pbr: Some(TwinPbrMaterialConfig {
                receive_video_fusion: true,
                ..Default::default()
            }),
            ..Default::default()
        });

        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-marker".into(),
            kind: TwinNodeKind::Marker,
            payload: Some(TwinNodePayload::Marker {
                marker_key: "mk".into(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: false,
                position_tween: true,
                auto_select: TwinAutoSelectMode::Carousel,
                carousel_interval_sec: 2.0,
                disable_lighting: false,
                self_lit: true,
                lod_distance: 5000.0,
                states: vec![TwinMarkerState::default()],
                items: vec![TwinMarkerItem {
                    key: "m1".into(),
                    name: "Sensor 1".into(),
                    position: [1.0, 0.0, 2.0],
                    ..Default::default()
                }],
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-flyline".into(),
            kind: TwinNodeKind::Flyline,
            payload: Some(TwinNodePayload::Flyline {
                pairs: vec![TwinFlylinePair {
                    id: "f1".into(),
                    start: [0.0, 0.0, 0.0],
                    end: [10.0, 0.0, 0.0],
                    curvature: 0.4,
                    ..Default::default()
                }],
                straight: false,
                thickness: 0.4,
                y_offset: 0.5,
                base_texture_url: None,
                emissive_texture_url: None,
                uv_speed: 1.5,
                tessellation: 16,
                emissive_intensity: 1.0,
                emissive_at_night: false,
                albedo_color: None,
                emissive_color: None,
                uv_direction: None,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-fence".into(),
            kind: TwinNodeKind::Fence,
            payload: Some(TwinNodePayload::Fence {
                points: vec![[0.0, 0.0, 0.0], [5.0, 0.0, 0.0], [5.0, 0.0, 5.0]],
                straight: false,
                height: 3.0,
                y_offset: 0.0,
                base_texture_url: None,
                emissive_texture_url: None,
                uv_speed: 1.0,
                has_pipe: true,
                pipe_radius: 0.2,
                offset: [0.0, 0.0, 0.0],
                closed: true,
                emissive_intensity: 1.0,
                emissive_at_night: false,
                pipe_y_offset: 0.0,
                albedo_color: None,
                emissive_color: None,
                uv_direction: None,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-pipeline".into(),
            kind: TwinNodeKind::Pipeline,
            payload: Some(TwinNodePayload::Pipeline {
                points: vec![[0.0, 0.0, 0.0], [0.0, 4.0, 0.0], [5.0, 4.0, 0.0]],
                radius: 0.3,
                offset: [0.0, 0.0, 0.0],
                lod_distance: 10000.0,
                connect_segments: true,
                base_texture_url: None,
                alpha_texture_url: None,
                emissive_texture_url: None,
                rough_metal_texture_url: None,
                uv_speed: 1.0,
                disable_lighting: false,
                unlit: false,
                emissive_intensity: 1.0,
                emissive_at_night: false,
                metallic: 0.0,
                albedo_color: None,
                emissive_color: None,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-streamer".into(),
            kind: TwinNodeKind::Streamer,
            payload: Some(TwinNodePayload::Streamer {
                points: vec![[-4.0, 0.2, 0.0], [0.0, 0.2, 2.0], [4.0, 0.2, 0.0]],
                width: 1.0,
                offset: [0.0, 0.0, 0.0],
                smoothness: 4.0,
                speed: 2.0,
                direction: TwinStreamerDirection::Reverse,
                texture_url: None,
                gradient_colors: vec!["#00ffff".into(), "#ff00ff".into()],
                emissive_intensity: 2.0,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-polygon".into(),
            kind: TwinNodeKind::Polygon,
            payload: Some(TwinNodePayload::Polygon {
                points: vec![
                    [-2.0, 0.0, -2.0],
                    [2.0, 0.0, -2.0],
                    [2.0, 0.0, 2.0],
                    [-2.0, 0.0, 2.0],
                ],
                curved: false,
                thickness: 0.5,
                color: "#38bdf8".into(),
                texture_url: None,
                offset: [0.0, 0.0, 0.0],
                outline_color: None,
                disable_lighting: false,
                unlit: false,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-heatmap".into(),
            kind: TwinNodeKind::Heatmap,
            payload: Some(TwinNodePayload::Heatmap {
                mode: TwinHeatmapMode::Heatmap,
                radius: 5.0,
                intensity: 1.0,
                precision: 10.0,
                gradient_colors: vec!["#00ff00".into(), "#ff0000".into()],
                max_threshold: 100.0,
                max_height: 4.0,
                wireframe: true,
                alpha_index: 1,
                alpha_mode: digitaltwin_scene::TwinAlphaBlendMode::Combine,
                points: vec![TwinHeatmapPoint {
                    position: [0.0, 0.0, 0.0],
                    lon_lat_alt: [0.0, 0.0, 0.0],
                    use_geo: false,
                    value: 80.0,
                }],
                render_mode: None,
                blur: 0.85,
                divisions: 32,
                bar_size: 1.0,
                bar_min_height: 0.2,
                bar_bloom_weight: 1.0,
                bar_gradient_weight: 0.5,
                position_offset: [0.0, 0.0, 0.0],
                rotation_y_offset: 0.0,
                bump_texture_url: None,
                opacity_texture_url: None,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-videofusion".into(),
            kind: TwinNodeKind::VideoFusion,
            payload: Some(TwinNodePayload::VideoFusion {
                kind: TwinVideoFusionKind::Projection,
                target_node_ids: vec!["p-polygon".into()],
                fov: 45.0,
                size: [8.0, 4.5],
                near: 0.5,
                far: 20.0,
                depth_bias: 0.002,
                video_url: "cam-feed".into(),
                alpha: 0.85,
                alpha_map_url: None,
                camera_pose: Some(CameraPose::default()),
                protocol_type: None,
                hls_url: None,
                rtsp_url: None,
                rtsp_transport: None,
                allow_h265: false,
                plane_distance: 10.0,
                back_face_culling: true,
            }),
            ..Default::default()
        });
        twin_doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "p-military".into(),
            kind: TwinNodeKind::MilitaryPlot,
            payload: Some(TwinNodePayload::MilitaryPlot {
                symbol_kind: "pincer-arrow".into(),
                points: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
                color: "#ef4444".into(),
                fill_color: "#ef444488".into(),
                stroke_width: 0.3,
                animated: true,
                clamp_to_ground: true,
                solid_height: 0.0,
                active_outline_color: None,
            }),
            ..Default::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-plot".into(),
                name: "3D Plotting".into(),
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

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        let mut light3d = Light3dRuntimeState::default();
        light3d.slot_active.insert(0, true);
        app.insert_resource(light3d);

        let state_arc = std::sync::Arc::new(state);
        let state_run = state_arc.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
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

        let reg = app.world().resource::<NodeVisualRegistry>();
        for id in [
            "p-marker",
            "p-flyline",
            "p-fence",
            "p-pipeline",
            "p-streamer",
            "p-polygon",
            "p-heatmap",
            "p-videofusion",
            "p-military",
        ] {
            let rec = reg.get(0, id).expect("plotting node registered");
            assert!(rec.root_entity.is_some(), "{id} missing root_entity");
            assert!(
                !rec.child_entities.is_empty(),
                "{id} should spawn child meshes"
            );
            assert!(rec.world_bounds.is_some(), "{id} missing world_bounds");
        }
        let hm_rec = reg.get(0, "p-heatmap").expect("p-heatmap");
        assert_eq!(
            app.world()
                .entity(hm_rec.child_entities[0])
                .get::<crate::materials::AlphaIndexSortOrder>(),
            Some(&crate::materials::AlphaIndexSortOrder(1))
        );

        // Verify Heatmap wireframe uses LineList (WebGPU/WebGL2 safe)
        let wf_mesh = heatmap_bar::build_heatmap_grid_mesh(
            &[(Vec3::ZERO, 50.0)],
            5.0,
            1.0,
            8,
            &[],
            100.0,
            4.0,
            true,
        );
        assert_eq!(wf_mesh.primitive_topology(), PrimitiveTopology::LineList);

        // Run one Update tick to verify PlottingPlugin systems process registrations cleanly.
        app.update();
        assert!(
            app.world()
                .resource::<markers::MarkerRuntimeState>()
                .clusters
                .contains_key(&(0, "p-marker".to_owned()))
        );
        assert!(
            app.world()
                .resource::<video_fusion::VideoFusionRegistry>()
                .projectors
                .contains_key(&(0, "p-videofusion".to_owned()))
        );

        // Exercise flyline, fence, pipeline, streamer, polygon, bar3d, video_fusion, and military_plot mesh builders
        let arc = flyline_fence::sample_flyline_arc(
            Vec3::ZERO,
            Vec3::new(10.0, 0.0, 0.0),
            false,
            0.5,
            1.0,
            12,
        );
        assert_eq!(arc.len(), 13);
        assert!(arc[6].y > 1.0);
        assert!(flyline_fence::build_flyline_mesh(&arc, 0.3).is_some());
        assert!(flyline_fence::build_fence_wall_mesh(&arc[..4], 3.0, 0.0, true).is_some());
        assert!(flyline_fence::build_perimeter_tube_mesh(&arc[..4], 0.1, 3.0, true).is_some());

        let pipe = pipeline_streamer::build_parallel_transport_pipeline_mesh(
            &[
                Vec3::ZERO,
                Vec3::new(0.0, 5.0, 0.0),
                Vec3::new(5.0, 5.0, 0.0),
            ],
            0.3,
            8,
            true,
        );
        assert!(pipe.is_some());
        let ribbon = pipeline_streamer::build_streamer_ribbon_mesh(
            &[Vec3::ZERO, Vec3::new(5.0, 0.0, 0.0)],
            1.0,
            &["#00ffff".into(), "#ff00ff".into()],
        );
        assert!(ribbon.is_some());
        let poly = pipeline_streamer::build_extruded_polygon_mesh(
            &[
                Vec3::new(-2.0, 0.0, -2.0),
                Vec3::new(2.0, 0.0, -2.0),
                Vec3::new(2.0, 0.0, 2.0),
                Vec3::new(-2.0, 0.0, 2.0),
            ],
            0.5,
        );
        assert!(poly.is_some());

        let frustum_mesh = video_fusion::build_frustum_wireframe_mesh(45.0, 1.6, 0.5, 20.0);
        assert_eq!(
            frustum_mesh.primitive_topology(),
            PrimitiveTopology::LineList
        );

        let contour = military_plot::build_military_symbol_contour(
            "attack-arrow",
            &[
                Vec3::ZERO,
                Vec3::new(6.0, 0.0, 2.0),
                Vec3::new(12.0, 0.0, 0.0),
            ],
        );
        assert!(contour.len() >= 5);
        assert!(military_plot::build_outline_stroke_mesh(&contour, 0.25, 0.05).is_some());
    }

    #[test]
    fn triggers_distance_hysteresis_and_ecs_frustum_eval() {
        use triggers::{
            DistanceZone, PlottingTriggerTarget, TriggerRuntimeState, evaluate_distance_hysteresis,
        };

        let (z1, e1) = evaluate_distance_hysteresis(DistanceZone::Unknown, 15.0, 20.0, 100.0);
        assert_eq!((z1, e1), (DistanceZone::Near, Some(true)));
        // Jitter slightly above 20m stays Near within hysteresis band
        let (z2, e2) = evaluate_distance_hysteresis(z1, 21.0, 20.0, 100.0);
        assert_eq!((z2, e2), (DistanceZone::Near, None));
        // Crossing far threshold emits DistanceFar once
        let (z3, e3) = evaluate_distance_hysteresis(z2, 105.0, 20.0, 100.0);
        assert_eq!((z3, e3), (DistanceZone::Far, Some(false)));
        let (z4, e4) = evaluate_distance_hysteresis(z3, 110.0, 20.0, 100.0);
        assert_eq!((z4, e4), (DistanceZone::Far, None));

        // Verify ECS Frustum::intersects_obb + Distance triggers
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, PlottingPlugin));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Pending3dEvents>();

        // Camera at origin looking toward -Z with a generous frustum enclosing (0, 0, -10)
        let frustum = PerspectiveProjection {
            fov: 45.0_f32.to_radians(),
            aspect_ratio: 1.0,
            near: 0.1,
            far: 200.0,
            ..default()
        }
        .compute_frustum(&GlobalTransform::IDENTITY);
        let _cam = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Camera::default(),
                GlobalTransform::IDENTITY,
                frustum,
                RenderLayers::layer(0),
            ))
            .id();

        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_world_bounds(
                0,
                "node-frustum",
                NodeWorldBounds {
                    center: [0.0, 0.0, -10.0],
                    size: [2.0, 2.0, 2.0],
                },
            );
        app.world_mut().spawn(PlottingTriggerTarget {
            slot: 0,
            node_id: "node-frustum".into(),
            layer_id: String::new(),
            distance_enabled: true,
            near_m: 15.0,
            far_m: 50.0,
            distance_target_id: None,
            frustum_enabled: true,
            frustum_camera_id: None,
        });

        app.update();
        let events = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(events.iter().any(
            |e| matches!(e, CanvasEvent::DistanceNear { node_id, .. } if node_id == "node-frustum")
        ));
        assert!(events.iter().any(
            |e| matches!(e, CanvasEvent::FrustumEnter { node_id, .. } if node_id == "node-frustum")
        ));

        // Second frame with no movement emits zero duplicate events
        app.update();
        let dup_events = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(dup_events.is_empty());

        // Move node behind camera -> FrustumExit
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_world_bounds(
                0,
                "node-frustum",
                NodeWorldBounds {
                    center: [0.0, 0.0, 60.0],
                    size: [2.0, 2.0, 2.0],
                },
            );
        app.update();
        let exit_events = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(exit_events.iter().any(
            |e| matches!(e, CanvasEvent::FrustumExit { node_id, .. } if node_id == "node-frustum")
        ));
        assert!(exit_events.iter().any(
            |e| matches!(e, CanvasEvent::DistanceFar { node_id, .. } if node_id == "node-frustum")
        ));
        let _ = std::mem::size_of::<TriggerRuntimeState>();
        let _ = TwinDistanceCheck::default();
    }

    #[test]
    fn camera2d_render_layers_none_does_not_shadow_camera3d_in_plotting_triggers() {
        assert_eq!(slot_from_render_layers(None), Some(0));
        assert_eq!(slot_from_render_layers(Some(&RenderLayers::none())), None);
        assert_eq!(
            slot_from_render_layers(Some(&RenderLayers::layer(3))),
            Some(3)
        );

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, PlottingPlugin));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Pending3dEvents>();

        // Spawn Camera2d at origin (10m from target) BEFORE Camera3d at (0, 0, 100) (110m from target).
        let cam2d_frustum = PerspectiveProjection {
            fov: 45.0_f32.to_radians(),
            aspect_ratio: 1.0,
            near: 0.1,
            far: 200.0,
            ..default()
        }
        .compute_frustum(&GlobalTransform::IDENTITY);
        app.world_mut().spawn((
            Camera2d,
            Camera {
                order: 1,
                ..default()
            },
            GlobalTransform::IDENTITY,
            cam2d_frustum,
            RenderLayers::none(),
        ));

        let cam3d_gt = GlobalTransform::from(Transform::from_xyz(0.0, 0.0, 100.0));
        let cam3d_frustum = PerspectiveProjection {
            fov: 45.0_f32.to_radians(),
            aspect_ratio: 1.0,
            near: 0.1,
            far: 200.0,
            ..default()
        }
        .compute_frustum(&cam3d_gt);
        app.world_mut().spawn((
            Camera3d::default(),
            Camera {
                order: 0,
                ..default()
            },
            cam3d_gt,
            cam3d_frustum,
            RenderLayers::layer(0),
        ));

        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_world_bounds(
                0,
                "node-cam-test",
                NodeWorldBounds {
                    center: [0.0, 0.0, -10.0],
                    size: [2.0, 2.0, 2.0],
                },
            );
        app.world_mut().spawn(triggers::PlottingTriggerTarget {
            slot: 0,
            node_id: "node-cam-test".into(),
            layer_id: String::new(),
            distance_enabled: true,
            near_m: 20.0,
            far_m: 80.0,
            distance_target_id: None,
            frustum_enabled: true,
            frustum_camera_id: None,
        });

        app.update();
        let events = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(
            events.iter().any(|e| matches!(
                e,
                CanvasEvent::DistanceFar { node_id, distance_m, .. }
                if node_id == "node-cam-test" && (*distance_m - 110.0).abs() < 1e-2
            )),
            "expected DistanceFar at ~110m from Camera3d, got: {events:?}"
        );
        assert!(
            !events
                .iter()
                .any(|e| matches!(e, CanvasEvent::DistanceNear { .. })),
            "Camera2d at origin must not trigger DistanceNear: {events:?}"
        );
    }

    fn assert_mesh_vertices_finite(label: &str, mesh: &Mesh) {
        if let Some(bevy::mesh::VertexAttributeValues::Float32x3(pos)) =
            mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        {
            for p in pos {
                assert!(
                    p[0].is_finite() && p[1].is_finite() && p[2].is_finite(),
                    "{label}: non-finite vertex position {p:?}"
                );
            }
        }
        if let Some(bevy::mesh::VertexAttributeValues::Float32x3(nrm)) =
            mesh.attribute(Mesh::ATTRIBUTE_NORMAL)
        {
            for n in nrm {
                assert!(
                    n[0].is_finite() && n[1].is_finite() && n[2].is_finite(),
                    "{label}: non-finite vertex normal {n:?}"
                );
            }
        }
    }

    #[test]
    fn plotting_mesh_builders_resist_nan_and_inf_without_panics() {
        let nan_pt = Vec3::new(f32::NAN, 0.0, 0.0);
        let inf_pt = Vec3::new(0.0, f32::INFINITY, 0.0);
        let finite_line = [Vec3::ZERO, Vec3::new(4.0, 0.0, 0.0)];
        let finite_tri = [
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(2.0, 0.0, 0.0),
            Vec3::new(1.0, 0.0, 2.0),
        ];

        assert!(
            flyline_fence::sample_flyline_arc(Vec3::ZERO, nan_pt, false, f32::NAN, f32::NAN, 8)
                .is_empty()
        );
        let arc_nan_scalars = flyline_fence::sample_flyline_arc(
            Vec3::ZERO,
            Vec3::X * 5.0,
            false,
            f32::NAN,
            f32::NAN,
            8,
        );
        assert!(arc_nan_scalars.iter().all(|p| p.is_finite()));

        if let Some(m) = flyline_fence::build_flyline_mesh(&finite_line, f32::NAN) {
            assert_mesh_vertices_finite("flyline_nan_thick", &m);
        }
        if let Some(m) =
            flyline_fence::build_fence_wall_mesh(&finite_line, f32::NAN, f32::INFINITY, true)
        {
            assert_mesh_vertices_finite("fence_wall_nan", &m);
        }
        if let Some(m) =
            flyline_fence::build_perimeter_tube_mesh(&finite_line, f32::NAN, f32::NAN, true)
        {
            assert_mesh_vertices_finite("fence_tube_nan", &m);
        }
        assert!(
            flyline_fence::build_closed_footprint_mesh(&[nan_pt, Vec3::X, Vec3::Z], 0.0,).is_none()
        );
        assert!(
            flyline_fence::build_closed_footprint_mesh(&[inf_pt, Vec3::X, Vec3::Z], f32::NAN,)
                .is_none()
        );

        if let Some(m) = pipeline_streamer::build_parallel_transport_pipeline_mesh(
            &[Vec3::ZERO, nan_pt, Vec3::new(5.0, 0.0, 0.0)],
            f32::NAN,
            8,
            true,
        ) {
            assert_mesh_vertices_finite("pipeline_nan", &m);
        }
        if let Some(m) = pipeline_streamer::build_streamer_ribbon_mesh(
            &[Vec3::ZERO, inf_pt, Vec3::new(5.0, 0.0, 0.0)],
            f32::NAN,
            &["#00ffff".into()],
        ) {
            assert_mesh_vertices_finite("streamer_nan", &m);
        }
        assert!(
            pipeline_streamer::build_extruded_polygon_mesh(&[nan_pt, Vec3::X, Vec3::Z], 0.5)
                .is_none()
        );
        assert!(
            pipeline_streamer::build_extruded_polygon_mesh(&[inf_pt, Vec3::X, Vec3::Z], 0.5)
                .is_none()
        );
        if let Some(m) = pipeline_streamer::build_extruded_polygon_mesh(&finite_tri, f32::INFINITY)
        {
            assert_mesh_vertices_finite("polygon_inf_thick", &m);
        }
        if let Some(m) = pipeline_streamer::build_extruded_polygon_mesh(&finite_tri, f32::NAN) {
            assert_mesh_vertices_finite("polygon_nan_thick", &m);
        }

        let frustum =
            video_fusion::build_frustum_wireframe_mesh(f32::NAN, f32::NAN, f32::NAN, f32::INFINITY);
        assert_mesh_vertices_finite("frustum_nan", &frustum);

        let contour = military_plot::build_military_symbol_contour(
            "attack-arrow",
            &[nan_pt, Vec3::ZERO, Vec3::X * 5.0],
        );
        assert!(contour.iter().all(|p| p.is_finite()));
        if let Some(m) =
            military_plot::build_outline_stroke_mesh(&finite_tri, f32::NAN, f32::INFINITY)
        {
            assert_mesh_vertices_finite("military_stroke_nan", &m);
        }
        assert!(
            military_plot::build_outline_stroke_mesh(&[nan_pt, Vec3::X, Vec3::Z], 0.2, 0.0)
                .is_none()
        );

        let hm = heatmap_bar::build_heatmap_grid_mesh(
            &[(nan_pt, f32::NAN), (Vec3::ZERO, 50.0)],
            f32::NAN,
            f32::INFINITY,
            8,
            &[],
            f32::NAN,
            f32::INFINITY,
            false,
        );
        assert_mesh_vertices_finite("heatmap_nan", &hm);
    }

    #[test]
    fn chinese_comma_diagnostics_emitted_for_all_plotting_node_kinds() {
        let mut twin_doc = TwinSceneDocument::default();

        let mut fly = TwinSceneNode {
            id: "cc-flyline".into(),
            kind: TwinNodeKind::Flyline,
            ..Default::default()
        };
        fly.extra_props.insert(
            "start-position".into(),
            TwinPropValue::Str("0\u{ff0c}0\u{ff0c}0".into()),
        );
        fly.extra_props.insert(
            "end-position".into(),
            TwinPropValue::Str("10\u{ff0c}0\u{ff0c}5".into()),
        );
        twin_doc.nodes.push(fly);

        let mut fence = TwinSceneNode {
            id: "cc-fence".into(),
            kind: TwinNodeKind::Fence,
            ..Default::default()
        };
        fence.extra_props.insert(
            "points".into(),
            TwinPropValue::Str(
                "0\u{ff0c}0\u{ff0c}0|4\u{ff0c}0\u{ff0c}0|4\u{ff0c}0\u{ff0c}4".into(),
            ),
        );
        twin_doc.nodes.push(fence);

        let mut pipe = TwinSceneNode {
            id: "cc-pipeline".into(),
            kind: TwinNodeKind::Pipeline,
            ..Default::default()
        };
        pipe.extra_props.insert(
            "points".into(),
            TwinPropValue::Str("0\u{ff0c}0\u{ff0c}0|5\u{ff0c}1\u{ff0c}0".into()),
        );
        twin_doc.nodes.push(pipe);

        let mut streamer = TwinSceneNode {
            id: "cc-streamer".into(),
            kind: TwinNodeKind::Streamer,
            ..Default::default()
        };
        streamer.extra_props.insert(
            "points".into(),
            TwinPropValue::Str("-2\u{ff0c}0\u{ff0c}0|2\u{ff0c}0\u{ff0c}0".into()),
        );
        twin_doc.nodes.push(streamer);

        let mut poly = TwinSceneNode {
            id: "cc-polygon".into(),
            kind: TwinNodeKind::Polygon,
            ..Default::default()
        };
        poly.extra_props.insert(
            "points".into(),
            TwinPropValue::Str(
                "0\u{ff0c}0\u{ff0c}0|2\u{ff0c}0\u{ff0c}0|1\u{ff0c}0\u{ff0c}2".into(),
            ),
        );
        twin_doc.nodes.push(poly);

        let mut heatmap = TwinSceneNode {
            id: "cc-heatmap".into(),
            kind: TwinNodeKind::Heatmap,
            ..Default::default()
        };
        heatmap.extra_props.insert(
            "points".into(),
            TwinPropValue::Str("0\u{ff0c}0\u{ff0c}0|3\u{ff0c}0\u{ff0c}3".into()),
        );
        twin_doc.nodes.push(heatmap);

        let mut mil = TwinSceneNode {
            id: "cc-military".into(),
            kind: TwinNodeKind::MilitaryPlot,
            ..Default::default()
        };
        mil.extra_props.insert(
            "points".into(),
            TwinPropValue::Str("0\u{ff0c}0\u{ff0c}0|6\u{ff0c}0\u{ff0c}2".into()),
        );
        twin_doc.nodes.push(mil);

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-cc".into(),
                name: "CC".into(),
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

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state_arc = std::sync::Arc::new(state);
        let state_run = state_arc.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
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

        let diags = app
            .world()
            .resource::<PlottingDiagnostics>()
            .entries
            .clone();
        let dtev = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        for id in [
            "cc-flyline",
            "cc-fence",
            "cc-pipeline",
            "cc-streamer",
            "cc-polygon",
            "cc-heatmap",
            "cc-military",
        ] {
            assert!(
                diags
                    .iter()
                    .any(|d| d.node_id == id
                        && d.code == PlottingDiagnosticCode::ChineseCommaNormalized),
                "expected ChineseCommaNormalized diagnostic for {id}, got: {diags:?}"
            );
            assert!(
                dtev.iter().any(|e| matches!(
                    e,
                    CanvasEvent::PlottingDiagnostic {
                        node_id,
                        code: PlottingDiagnosticKind::ChineseCommaNormalized,
                        ..
                    } if node_id == id
                )),
                "expected DTEV PlottingDiagnostic for {id}, got: {dtev:?}"
            );
        }
    }

    #[test]
    fn attach_trigger_target_only_enables_frustum_for_primitives() {
        let mut world = World::new();
        let mut queue = bevy::ecs::world::CommandQueue::default();
        let mut commands = Commands::new(&mut queue, &world);

        let prim = TwinSceneNode {
            id: "prim-node".into(),
            kind: TwinNodeKind::Primitive,
            frustum_check: true,
            ..Default::default()
        };
        let mut prim_cmd = commands.spawn_empty();
        let prim_ent = prim_cmd.id();
        attach_trigger_target_if_needed(&mut prim_cmd, 0, "", &prim);

        let gltf = TwinSceneNode {
            id: "gltf-node".into(),
            kind: TwinNodeKind::GltfModel,
            frustum_check: true,
            ..Default::default()
        };
        let mut gltf_cmd = commands.spawn_empty();
        let gltf_ent = gltf_cmd.id();
        attach_trigger_target_if_needed(&mut gltf_cmd, 0, "", &gltf);

        let marker_with_dist = TwinSceneNode {
            id: "mk-node".into(),
            kind: TwinNodeKind::Marker,
            frustum_check: true,
            distance_check: Some(TwinDistanceCheck {
                enabled: true,
                near_m: 10.0,
                far_m: 40.0,
                camera_id: None,
            }),
            ..Default::default()
        };
        let mut mk_cmd = commands.spawn_empty();
        let mk_ent = mk_cmd.id();
        attach_trigger_target_if_needed(&mut mk_cmd, 0, "", &marker_with_dist);

        queue.apply(&mut world);

        let prim_t = world
            .entity(prim_ent)
            .get::<triggers::PlottingTriggerTarget>()
            .expect("Primitive gets trigger target");
        assert!(prim_t.frustum_enabled);

        assert!(
            world
                .entity(gltf_ent)
                .get::<triggers::PlottingTriggerTarget>()
                .is_none(),
            "GltfModel with only frustum_check must not attach PlottingTriggerTarget"
        );

        let mk_t = world
            .entity(mk_ent)
            .get::<triggers::PlottingTriggerTarget>()
            .expect("Marker with distance_check keeps distance trigger");
        assert!(mk_t.distance_enabled);
        assert!(!mk_t.frustum_enabled);
    }

    #[test]
    fn auto_select_distance_and_carousel_do_not_clobber_across_3_ledgers() {
        use std::time::Duration;

        use bevy::camera::visibility::RenderLayers;
        use bevy::time::TimeUpdateStrategy;

        let make_marker_node = |id: &str, auto_select: TwinAutoSelectMode| TwinSceneNode {
            id: id.to_owned(),
            kind: TwinNodeKind::Marker,
            visible: true,
            position: [0.0, 0.0, 0.0],
            payload: Some(TwinNodePayload::Marker {
                marker_key: id.to_owned(),
                simultaneous_select: false,
                click_to_deselect: true,
                hide_unselected_on_select: true,
                position_tween: false,
                auto_select,
                carousel_interval_sec: 0.25,
                disable_lighting: false,
                self_lit: false,
                lod_distance: 5000.0,
                states: vec![TwinMarkerState {
                    state_id: "normal".into(),
                    ..Default::default()
                }],
                items: vec![
                    TwinMarkerItem {
                        key: "m1".into(),
                        name: "M1".into(),
                        position: [0.0, 0.0, 0.0],
                        state_id: "normal".into(),
                        ..Default::default()
                    },
                    TwinMarkerItem {
                        key: "m2".into(),
                        name: "M2".into(),
                        position: [120.0, 0.0, 0.0],
                        state_id: "normal".into(),
                        ..Default::default()
                    },
                ],
            }),
            ..Default::default()
        };

        // 1. Distance auto-select across Frame 1 -> Frame 2 (+ imperative override)
        let mut dist_twin = TwinSceneDocument::default();
        let mut dist_node = make_marker_node("mk-dist", TwinAutoSelectMode::Distance);
        dist_node
            .extra_props
            .insert("auto-select-distance".into(), TwinPropValue::Float(15.0));
        dist_twin.nodes.push(dist_node);

        let dist_doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-dist".into(),
                name: "B".into(),
                view: SceneView::Scene,
                camera: CameraPose {
                    position: [0.0, 0.0, 5.0],
                    target: [0.0, 0.0, 0.0],
                },
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(dist_twin.clone()),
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

        let dist_state = std::sync::Arc::new(parking_lot::Mutex::new(TwinSurfaceState::new(
            dist_doc,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        )));
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(
            16,
        )));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        app.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            Transform::from_xyz(0.0, 0.0, 5.0).looking_at(Vec3::ZERO, Vec3::Y),
            GlobalTransform::from(
                Transform::from_xyz(0.0, 0.0, 5.0).looking_at(Vec3::ZERO, Vec3::Y),
            ),
            RenderLayers::layer(0),
        ));

        let revisions = std::sync::Arc::new(parking_lot::Mutex::new(SyncedRevisions::default()));
        {
            let state_arc = dist_state.clone();
            let revs_ref = revisions.clone();
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        let state_guard = state_arc.lock();
                        let mut revs = revs_ref.lock();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: &state_guard,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: &mut revs,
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
                .expect("spawn distance marker");
        }

        // Frame 1: push surface ledger (empty, rev 0) -> step ECS -> drain & sync back to TwinSurfaceState
        {
            let state_guard = dist_state.lock();
            let mut marker_rt = app
                .world_mut()
                .resource_mut::<markers::MarkerRuntimeState>();
            markers::sync_slot_selected_markers(
                0,
                &state_guard.selected_markers,
                state_guard.selected_markers_revision,
                &mut marker_rt,
            );
        }
        app.update();
        let frame1_events = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        let frame1_sel_count = frame1_events
            .iter()
            .filter(|e| matches!(e, CanvasEvent::MarkerSelected { .. }))
            .count();
        assert_eq!(frame1_sel_count, 1, "Frame 1 should emit 1 MarkerSelected");
        {
            let mut state_guard = dist_state.lock();
            state_guard.sync_marker_events_from_3d(&frame1_events);
            assert_eq!(
                state_guard
                    .selected_markers
                    .get("mk-dist")
                    .map(Vec::as_slice),
                Some(&["m1".to_owned()][..]),
                "TwinSurfaceState ledger must receive Frame 1 auto-selection"
            );
        }

        // Verify Ledger 3 (SurfaceTriggerLedger) mirrors TwinSurfaceState
        triggers::clear_surface_trigger_ledger("test-3-ledger-dist");
        let mut surface_evts = Vec::new();
        {
            let state_guard = dist_state.lock();
            let snap = triggers::step_surface_triggers_and_markers(
                &triggers::SurfaceTriggerInput {
                    scope_key: "test-3-ledger-dist",
                    layer_id: "",
                    twin_doc: &dist_twin,
                    camera_pose: CameraPose {
                        position: [0.0, 0.0, 5.0],
                        target: [0.0, 0.0, 0.0],
                    },
                    proj_params: &digitaltwin_scene::CameraProjectionParams::default(),
                    viewport_wh: [800.0, 600.0],
                    local_pointer: None,
                    clicked_this_frame: false,
                    now_ms: 0.0,
                    marker_candidates: &[],
                    node_bounds: &HashMap::new(),
                    selected_markers: &state_guard.selected_markers,
                },
                &mut surface_evts,
            );
            assert_eq!(
                snap.selected_by_node.get("mk-dist").map(Vec::as_slice),
                Some(&["m1".to_owned()][..])
            );
        }

        // Frame 2: sync_slot_selected_markers must NOT clobber auto-selection; hide_unselected_on_select hides m2
        {
            let state_guard = dist_state.lock();
            let mut marker_rt = app
                .world_mut()
                .resource_mut::<markers::MarkerRuntimeState>();
            markers::sync_slot_selected_markers(
                0,
                &state_guard.selected_markers,
                state_guard.selected_markers_revision,
                &mut marker_rt,
            );
        }
        app.update();
        let frame2_events = app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        let frame2_sel_count = frame2_events
            .iter()
            .filter(|e| matches!(e, CanvasEvent::MarkerSelected { .. }))
            .count();
        assert_eq!(
            frame2_sel_count, 0,
            "Frame 2 must NOT re-emit duplicate MarkerSelected"
        );
        assert_eq!(
            app.world()
                .resource::<markers::MarkerRuntimeState>()
                .selected_keys(0, "mk-dist"),
            &["m1".to_owned()],
            "MarkerRuntimeState cluster.selected_keys must remain [m1] on Frame 2"
        );
        let mut vis_q = app
            .world_mut()
            .query::<(&markers::MarkerItemVisual, &Visibility)>();
        let mut m1_vis = None;
        let mut m2_vis = None;
        for (vis_meta, vis) in vis_q.iter(app.world()) {
            if vis_meta.node_id == "mk-dist" {
                if vis_meta.item_key == "m1" {
                    m1_vis = Some(*vis);
                } else if vis_meta.item_key == "m2" {
                    m2_vis = Some(*vis);
                }
            }
        }
        assert_eq!(m1_vis, Some(Visibility::Inherited));
        assert_eq!(
            m2_vis,
            Some(Visibility::Hidden),
            "hide_unselected_on_select must hide unselected sibling m2 on Frame 2"
        );

        // Imperative override via select_marker bumps revision and updates MarkerRuntimeState
        {
            let mut state_guard = dist_state.lock();
            state_guard
                .select_marker("", "m2")
                .expect("imperative select_marker m2");
            let mut marker_rt = app
                .world_mut()
                .resource_mut::<markers::MarkerRuntimeState>();
            markers::sync_slot_selected_markers(
                0,
                &state_guard.selected_markers,
                state_guard.selected_markers_revision,
                &mut marker_rt,
            );
        }
        assert_eq!(
            app.world()
                .resource::<markers::MarkerRuntimeState>()
                .selected_keys(0, "mk-dist"),
            &["m2".to_owned()]
        );

        // 2. Carousel auto-select across Frame 1 -> Frame 2 (no clobber, no duplicate) -> Frame 3 (advance)
        let mut car_twin = TwinSceneDocument::default();
        car_twin
            .nodes
            .push(make_marker_node("mk-car", TwinAutoSelectMode::Carousel));
        let car_doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-car".into(),
                name: "B".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(car_twin),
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
        let car_state = std::sync::Arc::new(parking_lot::Mutex::new(TwinSurfaceState::new(
            car_doc,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        )));
        let mut car_app = App::new();
        car_app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        car_app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(
            300,
        )));
        car_app.insert_resource(Assets::<Mesh>::default());
        car_app.insert_resource(Assets::<Image>::default());
        car_app.insert_resource(Assets::<StandardMaterial>::default());
        car_app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        car_app.insert_resource(SceneRuntimeClock::default());
        car_app.insert_resource(Light3dRuntimeState::default());

        let car_revs = std::sync::Arc::new(parking_lot::Mutex::new(SyncedRevisions::default()));
        {
            let state_arc = car_state.clone();
            let revs_ref = car_revs.clone();
            car_app
                .world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        let state_guard = state_arc.lock();
                        let mut revs = revs_ref.lock();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: &state_guard,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: &mut revs,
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
                .expect("spawn carousel marker");
        }

        // First update consumes registration & triggers first carousel selection ("m1") after 300ms dt (first frame dt=0, second frame dt=300ms)
        car_app.update();
        car_app.update();
        let c1_events = car_app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert_eq!(
            c1_events
                .iter()
                .filter(|e| matches!(e, CanvasEvent::MarkerSelected { marker_id, .. } if marker_id == "m1"))
                .count(),
            1
        );
        {
            let mut state_guard = car_state.lock();
            state_guard.sync_marker_events_from_3d(&c1_events);
            assert_eq!(
                state_guard
                    .selected_markers
                    .get("mk-car")
                    .map(Vec::as_slice),
                Some(&["m1".to_owned()][..])
            );
        }

        // Next frame within interval (50ms): must not clobber or duplicate
        car_app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(
            50,
        )));
        {
            let state_guard = car_state.lock();
            let mut marker_rt = car_app
                .world_mut()
                .resource_mut::<markers::MarkerRuntimeState>();
            markers::sync_slot_selected_markers(
                0,
                &state_guard.selected_markers,
                state_guard.selected_markers_revision,
                &mut marker_rt,
            );
        }
        car_app.update();
        let c2_events = car_app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        assert!(
            c2_events.is_empty(),
            "expected no duplicate carousel events: {c2_events:?}"
        );
        assert_eq!(
            car_app
                .world()
                .resource::<markers::MarkerRuntimeState>()
                .selected_keys(0, "mk-car"),
            &["m1".to_owned()]
        );

        // Advance past interval (250ms): carousel rotates cleanly to "m2"
        car_app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(
            250,
        )));
        car_app.update();
        let c3_events = car_app
            .world_mut()
            .resource_mut::<Pending3dEvents>()
            .drain_for_slot(0);
        {
            let mut state_guard = car_state.lock();
            state_guard.sync_marker_events_from_3d(&c3_events);
            assert_eq!(
                state_guard
                    .selected_markers
                    .get("mk-car")
                    .map(Vec::as_slice),
                Some(&["m2".to_owned()][..])
            );
        }
    }

    #[test]
    fn uv_scroll_plotting_nodes_bind_repeating_procedural_texture_without_custom_urls() {
        use bevy::time::TimeUpdateStrategy;
        use std::time::Duration;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, PlottingPlugin));
        app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(
            100,
        )));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Pending3dEvents>();

        let nodes = vec![
            TwinSceneNode {
                id: "fly-1".into(),
                kind: TwinNodeKind::Flyline,
                payload: Some(TwinNodePayload::Flyline {
                    pairs: vec![digitaltwin_scene::TwinFlylinePair {
                        id: "p1".into(),
                        start: [-4.0, 0.0, 0.0],
                        end: [4.0, 0.0, 0.0],
                        start_geo: [0.0; 3],
                        end_geo: [0.0; 3],
                        use_geo: false,
                        speed: 1.0,
                        curvature: 0.3,
                    }],
                    straight: false,
                    thickness: 0.25,
                    y_offset: 0.0,
                    base_texture_url: None,
                    emissive_texture_url: None,
                    uv_speed: 1.5,
                    tessellation: 16,
                    emissive_intensity: 1.0,
                    emissive_at_night: false,
                    albedo_color: None,
                    emissive_color: None,
                    uv_direction: None,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fence-1".into(),
                kind: TwinNodeKind::Fence,
                payload: Some(TwinNodePayload::Fence {
                    points: vec![[-2.0, 0.0, -2.0], [2.0, 0.0, -2.0], [2.0, 0.0, 2.0]],
                    straight: true,
                    height: 2.0,
                    y_offset: 0.0,
                    has_pipe: false,
                    pipe_radius: 0.1,
                    base_texture_url: None,
                    emissive_texture_url: None,
                    uv_speed: 1.0,
                    offset: [0.0, 0.0, 0.0],
                    closed: true,
                    emissive_intensity: 1.0,
                    emissive_at_night: false,
                    pipe_y_offset: 0.0,
                    albedo_color: None,
                    emissive_color: None,
                    uv_direction: None,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "pipe-1".into(),
                kind: TwinNodeKind::Pipeline,
                payload: Some(TwinNodePayload::Pipeline {
                    points: vec![[-3.0, 0.5, 0.0], [3.0, 0.5, 0.0]],
                    radius: 0.2,
                    offset: [0.0; 3],
                    lod_distance: 0.0,
                    connect_segments: true,
                    base_texture_url: None,
                    alpha_texture_url: None,
                    emissive_texture_url: None,
                    rough_metal_texture_url: None,
                    uv_speed: 1.2,
                    disable_lighting: false,
                    unlit: false,
                    emissive_intensity: 1.0,
                    emissive_at_night: false,
                    metallic: 0.0,
                    albedo_color: None,
                    emissive_color: None,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "stream-1".into(),
                kind: TwinNodeKind::Streamer,
                payload: Some(TwinNodePayload::Streamer {
                    points: vec![[-3.0, 0.2, 1.0], [3.0, 0.2, 1.0]],
                    width: 1.0,
                    offset: [0.0; 3],
                    smoothness: 4.0,
                    speed: 1.0,
                    direction: digitaltwin_scene::TwinStreamerDirection::Forward,
                    emissive_intensity: 2.0,
                    gradient_colors: vec!["#06b6d4".into(), "#3b82f6".into()],
                    texture_url: None,
                }),
                ..TwinSceneNode::default()
            },
        ];
        let doc = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        for node in &nodes {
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
                                commands: &mut cmds,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                binary_hub: None,
                                visual_registry: &mut reg,
                                fx_diagnostics: None,
                            };
                            assert_eq!(spawn_node(&mut ctx), NodeSpawnOutcome::Handled);
                        }
                    });
                });
            });
            app.world_mut().flush();
        }

        // First frame binds procedural fallback texture and initializes Time; second frame advances UV.
        app.update();
        app.update();

        let anim_mats: Vec<(Handle<StandardMaterial>, Vec2)> = app
            .world_mut()
            .query::<&UvScrollAnim>()
            .iter(app.world())
            .map(|a| (a.material.clone(), a.offset))
            .collect();
        assert_eq!(anim_mats.len(), 4);

        let mats = app.world().resource::<Assets<StandardMaterial>>();
        let imgs = app.world().resource::<Assets<Image>>();
        for (mat_h, offset) in anim_mats {
            let mat = mats.get(&mat_h).expect("material");
            let tex_h = mat
                .base_color_texture
                .as_ref()
                .expect("procedural fallback base_color_texture must be bound");
            assert!(
                mat.emissive_texture.is_some(),
                "procedural fallback emissive_texture must be bound"
            );
            let img = imgs.get(tex_h).expect("fallback image");
            assert!(matches!(
                &img.sampler,
                ImageSampler::Descriptor(desc)
                    if desc.address_mode_u == ImageAddressMode::Repeat
                    && desc.address_mode_v == ImageAddressMode::Repeat
            ));
            assert!(
                offset.length_squared() > 1e-6,
                "expected UV offset to advance, got {offset:?}"
            );
            assert_ne!(
                mat.uv_transform,
                Affine2::IDENTITY,
                "expected mat.uv_transform to animate"
            );
        }
    }

    #[test]
    fn delegated_plotting_map_matches_per_node_lookup_and_avoids_alloc_for_plain_groups() {
        let mut plain_parent = TwinSceneNode {
            id: "grp".into(),
            kind: TwinNodeKind::TransformGroup,
            ..Default::default()
        };
        plain_parent
            .extra_props
            .insert("kitPieceType".into(), TwinPropValue::Str("group".into()));
        let plain_child = TwinSceneNode {
            id: "box-1".into(),
            kind: TwinNodeKind::Primitive,
            parent_id: Some("grp".into()),
            ..Default::default()
        };
        let plain_nodes = [plain_parent, plain_child];
        let fast_map = DelegatedPlottingMap::new(&plain_nodes);
        assert!(fast_map.by_index.is_empty());
        assert_eq!(fast_map.get(0), None);
        assert_eq!(fast_map.get(1), None);

        let mk_mgr = TwinSceneNode {
            id: "mk-mgr".into(),
            kind: TwinNodeKind::Marker,
            ..Default::default()
        };
        let mut mk_c1 = TwinSceneNode {
            id: "mk-c1".into(),
            kind: TwinNodeKind::Marker,
            parent_id: Some("mk-mgr".into()),
            ..Default::default()
        };
        mk_c1.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("marker-v2".into()),
        );
        let mut mk_c2 = TwinSceneNode {
            id: "mk-c2".into(),
            kind: TwinNodeKind::Marker,
            parent_id: Some("mk-mgr".into()),
            ..Default::default()
        };
        mk_c2.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("data-marker-v2".into()),
        );

        let fen_mgr = TwinSceneNode {
            id: "fen-mgr".into(),
            kind: TwinNodeKind::Fence,
            ..Default::default()
        };
        let mut fen_hidden = TwinSceneNode {
            id: "fen-hidden".into(),
            kind: TwinNodeKind::Primitive,
            parent_id: Some("fen-mgr".into()),
            visible: false,
            ..Default::default()
        };
        fen_hidden
            .extra_props
            .insert("kitPieceType".into(), TwinPropValue::Str("fence".into()));
        let mut fen_first_vis = TwinSceneNode {
            id: "fen-vis-1".into(),
            kind: TwinNodeKind::Primitive,
            parent_id: Some("fen-mgr".into()),
            visible: true,
            ..Default::default()
        };
        fen_first_vis.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("electronic-fence".into()),
        );
        let mut fen_second_vis = TwinSceneNode {
            id: "fen-vis-2".into(),
            kind: TwinNodeKind::Primitive,
            parent_id: Some("fen-mgr".into()),
            visible: true,
            ..Default::default()
        };
        fen_second_vis
            .extra_props
            .insert("kitPieceType".into(), TwinPropValue::Str("polygon".into()));
        let mut fen_managed = TwinSceneNode {
            id: "fen-managed".into(),
            kind: TwinNodeKind::Primitive,
            parent_id: Some("fen-mgr".into()),
            visible: true,
            ..Default::default()
        };
        fen_managed
            .extra_props
            .insert("kitPieceType".into(), TwinPropValue::Str("polygon".into()));
        fen_managed
            .extra_props
            .insert("__renderedByManager".into(), TwinPropValue::Bool(true));

        let fly_mgr = TwinSceneNode {
            id: "fly-mgr".into(),
            kind: TwinNodeKind::Flyline,
            ..Default::default()
        };
        let mut fly_child = TwinSceneNode {
            id: "fly-c1".into(),
            kind: TwinNodeKind::Flyline,
            parent_id: Some("fly-mgr".into()),
            ..Default::default()
        };
        fly_child
            .extra_props
            .insert("kitPieceType".into(), TwinPropValue::Str("flyline".into()));

        let vf_mgr = TwinSceneNode {
            id: "vf-mgr".into(),
            kind: TwinNodeKind::VideoFusion,
            ..Default::default()
        };
        let mut vf_child = TwinSceneNode {
            id: "vf-c1".into(),
            kind: TwinNodeKind::VideoFusion,
            parent_id: Some("vf-mgr".into()),
            ..Default::default()
        };
        vf_child.extra_props.insert(
            "kitPieceType".into(),
            TwinPropValue::Str("fusion-v2".into()),
        );

        let complex = [
            mk_mgr,
            mk_c1,
            mk_c2,
            fen_mgr,
            fen_hidden,
            fen_first_vis,
            fen_second_vis,
            fen_managed,
            fly_mgr,
            fly_child,
            vf_mgr,
            vf_child,
        ];
        let map = DelegatedPlottingMap::new(&complex);
        for (idx, node) in complex.iter().enumerate() {
            assert_eq!(
                map.get(idx),
                is_delegated_plotting_child(node, &complex),
                "mismatch at idx={idx} node={}",
                node.id
            );
        }
        assert_eq!(map.get(1), Some(true));
        assert_eq!(map.get(2), Some(true));
        assert_eq!(map.get(4), None);
        assert_eq!(map.get(5), Some(false));
        assert_eq!(map.get(6), None);
        assert_eq!(map.get(7), Some(false));
        assert_eq!(map.get(9), Some(false));
        assert_eq!(map.get(11), Some(false));
    }
}
