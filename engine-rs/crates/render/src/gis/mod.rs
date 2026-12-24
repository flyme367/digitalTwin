//! M3.3 GIS Imagery, GIS Terrain, 3D Tiles (`tileset.json` + monomerization), and Vector GIS (`F12`).

pub mod imagery;
pub mod json_mini;
pub mod monomer;
pub mod terrain_gis;
pub mod tiles3d;
pub mod vector_gis;

use bevy::{
    asset::RenderAssetUsages,
    camera::{primitives::Aabb, visibility::RenderLayers},
    ecs::system::SystemParam,
    light::NotShadowCaster,
    mesh::{Indices, PrimitiveTopology},
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use digitaltwin_scene::{TwinNodeKind, TwinPropValue, TwinSceneDocument, TwinSceneNode};

use crate::{
    node_props::{prop_bool, prop_f32_opt, prop_str},
    postfx::quality::parse_hex_color,
    scene3d::{NodeSpawnContext, NodeSpawnOutcome},
};

pub use imagery::{
    GisImageryGradeSpec, GisImageryTileCache, ImageryDynamicFocusState, PendingImageryTile,
    camera_altitude_to_zoom, enu_to_lon_lat, poll_pending_imagery_tiles,
    update_dynamic_imagery_camera_focus,
};
pub use monomer::{MonomerZoneEntity, Tiles3dChildMeshMarker, update_monomer_overlays};
pub use terrain_gis::{PendingGisTerrain, poll_pending_gis_terrain};
pub use tiles3d::{
    PendingTiles3d, Tiles3dNodeRuntime, Tiles3dRuntimeCache, Tiles3dRuntimeStats,
    poll_pending_tiles3d, update_tiles3d_lod_and_lighting,
};
pub use vector_gis::{
    GisVectorLabelEntry, GisVectorLabelRegistry, PendingGisVector, poll_pending_gis_vectors,
};

const DEFAULT_GIS_GLOBE_COLOR: Color = Color::srgb(
    0x0b as f32 / 255.0,
    0x16 as f32 / 255.0,
    0x28 as f32 / 255.0,
);
const DEFAULT_STANDALONE_TERRAIN_COLOR: Color = Color::srgb(0.28, 0.36, 0.28);

/// 8-field ShanHaiBi `GIS层 -> 地图滤镜` parameters applied live to 3D GIS imagery and globe surfaces.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GisMapFilter {
    /// Master enable switch (`useFilter`).
    pub enabled: bool,
    /// Grayscale percentage (`0..=100`, `filterGrayscale`).
    pub grayscale: f32,
    /// Invert percentage (`0..=100`, `filterInvert`).
    pub invert: f32,
    /// Sepia percentage (`0..=100`, `filterSepia`).
    pub sepia: f32,
    /// Hue rotation in degrees (`filterHueRotate`).
    pub hue_rotate: f32,
    /// Saturation percentage (`0..=300`, `100` = neutral, `filterSaturate`).
    pub saturate: f32,
    /// Brightness / linear multiplier percentage (`0..=300`, `100` = neutral, `filterBrightness`).
    pub brightness: f32,
    /// Contrast percentage (`0..=300`, `100` = neutral, `filterContrast`).
    pub contrast: f32,
}

impl Default for GisMapFilter {
    fn default() -> Self {
        Self {
            enabled: false,
            grayscale: 0.0,
            invert: 0.0,
            sepia: 0.0,
            hue_rotate: 0.0,
            saturate: 100.0,
            brightness: 100.0,
            contrast: 100.0,
        }
    }
}

#[inline]
fn sanitize_filter_f32(v: f32, lo: f32, hi: f32, fallback: f32) -> f32 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        fallback
    }
}

impl GisMapFilter {
    /// Returns a sanitized copy with finite clamped channel values.
    #[must_use]
    pub fn sanitized(&self) -> Self {
        let hue = if self.hue_rotate.is_finite() {
            self.hue_rotate.rem_euclid(360.0)
        } else {
            0.0
        };
        Self {
            enabled: self.enabled,
            grayscale: sanitize_filter_f32(self.grayscale, 0.0, 100.0, 0.0),
            invert: sanitize_filter_f32(self.invert, 0.0, 100.0, 0.0),
            sepia: sanitize_filter_f32(self.sepia, 0.0, 100.0, 0.0),
            hue_rotate: hue,
            saturate: sanitize_filter_f32(self.saturate, 0.0, 300.0, 100.0),
            brightness: sanitize_filter_f32(self.brightness, 0.0, 300.0, 100.0),
            contrast: sanitize_filter_f32(self.contrast, 0.0, 300.0, 100.0),
        }
    }

    /// Returns `true` when the filter is disabled or all 7 channels are at neutral identity.
    #[must_use]
    pub fn is_identity(&self) -> bool {
        if !self.enabled {
            return true;
        }
        let s = self.sanitized();
        let hue_dist = s.hue_rotate.min(360.0 - s.hue_rotate);
        s.grayscale < 1e-2
            && s.invert < 1e-2
            && s.sepia < 1e-2
            && hue_dist < 1e-2
            && (s.saturate - 100.0).abs() < 1e-2
            && (s.brightness - 100.0).abs() < 1e-2
            && (s.contrast - 100.0).abs() < 1e-2
    }

    /// Quantized cache signature for `GisImageryTileCache` keys.
    #[must_use]
    pub fn cache_signature(&self) -> String {
        if self.is_identity() {
            return "gf0".to_owned();
        }
        let s = self.sanitized();
        format!(
            "gf{:.1}_{:.1}_{:.1}_{:.1}_{:.1}_{:.1}_{:.1}",
            s.grayscale, s.invert, s.sepia, s.hue_rotate, s.saturate, s.brightness, s.contrast,
        )
    }

    /// Applies the 7-channel ShanHaiBi `地图滤镜` math to normalized sRGB `[r, g, b]` (`0..=1`).
    ///
    /// Matches `digitaltwin_map2d_gis_worker::tile_grade::apply_theme_and_filter_rgba_raw` 1:1.
    #[must_use]
    #[inline]
    pub fn apply_srgb(&self, mut r: f32, mut g: f32, mut b: f32) -> (f32, f32, f32) {
        if self.is_identity() {
            return (r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0));
        }
        let s = self.sanitized();
        let gs = s.grayscale * 0.01;
        let sep = s.sepia * 0.01;
        let inv = s.invert * 0.01;
        let sat = s.saturate * 0.01;
        let bri = s.brightness * 0.01;
        let con = s.contrast * 0.01;

        if gs > 0.0 {
            let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r += (lum - r) * gs;
            g += (lum - g) * gs;
            b += (lum - b) * gs;
        }
        if sep > 0.0 {
            let sr = r * 0.393 + g * 0.769 + b * 0.189;
            let sg = r * 0.349 + g * 0.686 + b * 0.168;
            let sb = r * 0.272 + g * 0.534 + b * 0.131;
            r += (sr - r) * sep;
            g += (sg - g) * sep;
            b += (sb - b) * sep;
        }
        if inv > 0.0 {
            r += ((1.0 - r) - r) * inv;
            g += ((1.0 - g) - g) * inv;
            b += ((1.0 - b) - b) * inv;
        }
        let hue_dist = s.hue_rotate.min(360.0 - s.hue_rotate);
        if hue_dist > 0.01 {
            let (hsin, hcos) = s.hue_rotate.to_radians().sin_cos();
            let nr = r * (0.213 + hcos * 0.787 - hsin * 0.213)
                + g * (0.715 - hcos * 0.715 - hsin * 0.715)
                + b * (0.072 - hcos * 0.072 + hsin * 0.928);
            let ng = r * (0.213 - hcos * 0.213 + hsin * 0.143)
                + g * (0.715 + hcos * 0.285 + hsin * 0.140)
                + b * (0.072 - hcos * 0.072 - hsin * 0.283);
            let nb = r * (0.213 - hcos * 0.213 - hsin * 0.787)
                + g * (0.715 - hcos * 0.715 + hsin * 0.715)
                + b * (0.072 + hcos * 0.928 + hsin * 0.072);
            r = nr;
            g = ng;
            b = nb;
        }
        if (sat - 1.0).abs() > 0.01 {
            let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = lum + (r - lum) * sat;
            g = lum + (g - lum) * sat;
            b = lum + (b - lum) * sat;
        }
        r *= bri;
        g *= bri;
        b *= bri;
        r = (r - 0.5) * con + 0.5;
        g = (g - 0.5) * con + 0.5;
        b = (b - 0.5) * con + 0.5;
        (r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0))
    }

    /// Applies this filter to a Bevy [`Color`], preserving alpha.
    #[must_use]
    pub fn apply_color(&self, color: Color) -> Color {
        if self.is_identity() {
            return color;
        }
        let s = color.to_srgba();
        let (r, g, b) = self.apply_srgb(s.red, s.green, s.blue);
        Color::srgba(r, g, b, s.alpha)
    }
}

/// Live 3D `GIS层` folder configuration resolved from the scene's `group-gis` (`folderRole == "gis"`) node.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GisLayerConfig {
    /// True when the scene contains a `GIS层` folder (`group-gis` / `folderRole == "gis"`).
    pub has_gis_folder: bool,
    /// Whether the `GIS层` folder is visible (`visible != false` and `enable != false`).
    pub visible: bool,
    /// Base globe surface color (`globeColor`, default `#0b1628`).
    pub globe_color: Color,
    /// True when `globeColor` was explicitly specified on the `GIS层` node.
    pub has_explicit_globe_color: bool,
    /// Whether `显示线框` (`wireframe`) is enabled on GIS terrain & imagery surfaces.
    pub wireframe: bool,
    /// Whether `估算法向` (`enableLighting`) is enabled on GIS terrain surfaces.
    pub enable_lighting: bool,
    /// Whether `启用阴影` (`shadows`) is enabled on GIS terrain surfaces.
    pub shadows: bool,
    /// Whether `地形产生遮挡` (`depthTestAgainstTerrain`) is enabled.
    pub depth_test_against_terrain: bool,
    /// Whether `启用分割线` (`splitEnabled`) is enabled (renders a split comparison divider).
    pub split_enabled: bool,
    /// Active 8-field `地图滤镜` settings from `GIS层`.
    pub filter: GisMapFilter,
}

impl Default for GisLayerConfig {
    fn default() -> Self {
        Self {
            has_gis_folder: false,
            visible: true,
            globe_color: DEFAULT_GIS_GLOBE_COLOR,
            has_explicit_globe_color: false,
            wireframe: false,
            enable_lighting: false,
            shadows: false,
            depth_test_against_terrain: false,
            split_enabled: false,
            filter: GisMapFilter::default(),
        }
    }
}

/// Returns `true` when `node` represents the built-in 3D `GIS层` role folder.
#[must_use]
pub fn is_gis_layer_folder_node(node: &TwinSceneNode) -> bool {
    node.kind == TwinNodeKind::TransformGroup
        && (node.id == "group-gis"
            || matches!(
                node.extra_props.get("folderRole"),
                Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("gis")
            )
            || matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("gis-layer")
            ))
}

impl GisLayerConfig {
    /// Extracts the live [`GisLayerConfig`] from `doc.nodes` (`group-gis` / `folderRole == "gis"`).
    #[must_use]
    pub fn from_twin_doc(doc: &TwinSceneDocument) -> Self {
        let Some(node) = doc.nodes.iter().find(|n| is_gis_layer_folder_node(n)) else {
            return Self::default();
        };
        let visible = node.visible && prop_bool(node, &["enable", "enabled"], true);
        let parsed_globe = prop_str(
            node,
            &["globeColor", "globe-color", "earthColor", "earth-color"],
        )
        .and_then(parse_hex_color);
        let (globe_color, has_explicit_globe_color) = match parsed_globe {
            Some(c) => (c, true),
            None => (DEFAULT_GIS_GLOBE_COLOR, false),
        };
        let filter = GisMapFilter {
            enabled: prop_bool(node, &["useFilter", "use-filter", "filterEnabled"], false),
            grayscale: prop_f32_opt(node, &["filterGrayscale", "grayscale"]).unwrap_or(0.0),
            invert: prop_f32_opt(node, &["filterInvert", "invert"]).unwrap_or(0.0),
            sepia: prop_f32_opt(node, &["filterSepia", "sepia"]).unwrap_or(0.0),
            hue_rotate: prop_f32_opt(node, &["filterHueRotate", "hueRotate", "hue-rotate"])
                .unwrap_or(0.0),
            saturate: prop_f32_opt(node, &["filterSaturate", "saturate"]).unwrap_or(100.0),
            brightness: prop_f32_opt(node, &["filterBrightness", "brightness"]).unwrap_or(100.0),
            contrast: prop_f32_opt(node, &["filterContrast", "contrast"]).unwrap_or(100.0),
        }
        .sanitized();

        Self {
            has_gis_folder: true,
            visible,
            globe_color,
            has_explicit_globe_color,
            wireframe: prop_bool(node, &["wireframe", "showWireframe"], false),
            enable_lighting: prop_bool(node, &["enableLighting", "enable-lighting"], false),
            shadows: prop_bool(node, &["shadows", "enableShadows"], false),
            depth_test_against_terrain: prop_bool(
                node,
                &["depthTestAgainstTerrain", "depth-test-against-terrain"],
                false,
            ),
            split_enabled: prop_bool(node, &["splitEnabled", "split-enabled"], false),
            filter,
        }
    }

    /// Returns the effective terrain/globe base color with active `地图滤镜` applied.
    #[must_use]
    pub fn effective_globe_color(&self) -> Color {
        let base = if self.has_gis_folder || self.has_explicit_globe_color {
            self.globe_color
        } else {
            DEFAULT_STANDALONE_TERRAIN_COLOR
        };
        self.filter.apply_color(base)
    }

    /// Returns the effective globe color as `[r, g, b]` `u8` in sRGB space.
    #[must_use]
    pub fn effective_globe_rgb_u8(&self) -> [u8; 3] {
        let s = self.effective_globe_color().to_srgba();
        [
            (s.red.clamp(0.0, 1.0) * 255.0).round() as u8,
            (s.green.clamp(0.0, 1.0) * 255.0).round() as u8,
            (s.blue.clamp(0.0, 1.0) * 255.0).round() as u8,
        ]
    }
}

/// Child `LineList` wireframe overlay spawned on GIS terrain/imagery when `GIS层 -> 显示线框` is active.
#[derive(Component, Debug, Clone, Copy)]
pub struct GisWireframeOverlay {
    /// Canvas slot index.
    pub slot: usize,
    /// Target GIS terrain or imagery entity.
    pub target: Entity,
    /// Last terrain `mesh_revision` baked into this wireframe mesh (`0` for flat imagery grids).
    pub mesh_revision: u64,
}

/// Surrounding globe base-color disc spawned beneath 3D GIS terrain/imagery to honor `GIS层 -> 地球颜色`.
#[derive(Component, Debug, Clone)]
pub struct GisGlobeBackdrop {
    /// Canvas slot index.
    pub slot: usize,
    /// Last applied effective globe color.
    pub applied_color: Color,
    /// Center XZ world position.
    pub center_xz: [f32; 2],
    /// World Y level beneath the terrain/imagery.
    pub y_level: f32,
    /// Backdrop `StandardMaterial` handle.
    pub material: Handle<StandardMaterial>,
}

/// Translucent reflective water surface overlay spawned on `GisTerrain` when `显示水面` (`requestWaterMask`) is active.
#[derive(Component, Debug, Clone)]
pub struct GisWaterMaskOverlay {
    /// Canvas slot index.
    pub slot: usize,
    /// Target `PendingGisTerrain` entity.
    pub target: Entity,
    /// Water plane X span.
    pub width: f32,
    /// Water plane Z span.
    pub depth: f32,
    /// Local Y waterline elevation.
    pub water_y: f32,
}

/// Center comparison divider ribbon spawned on GIS terrain/imagery when `GIS层 -> 启用分割线` is active.
#[derive(Component, Debug, Clone, Copy)]
pub struct GisSplitDividerOverlay {
    /// Canvas slot index.
    pub slot: usize,
    /// Target GIS terrain or imagery entity.
    pub target: Entity,
}

/// Installs the GIS imagery, terrain flattening, 3D Tiles, monomerization, and Vector GIS plugin.
pub struct GisPlugin;

impl Plugin for GisPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<GisImageryTileCache>()
            .init_resource::<Tiles3dRuntimeCache>()
            .init_resource::<Tiles3dRuntimeStats>()
            .init_resource::<GisVectorLabelRegistry>()
            .init_resource::<crate::materials::TerrainAsyncConfig>()
            .init_resource::<crate::materials::TerrainFrameSliceBudgetState>()
            .add_observer(tiles3d::on_tiles3d_world_instance_ready)
            .add_systems(
                Update,
                (
                    imagery::update_dynamic_imagery_camera_focus,
                    imagery::poll_pending_imagery_tiles
                        .after(imagery::update_dynamic_imagery_camera_focus),
                    terrain_gis::poll_pending_gis_terrain,
                    sync_gis_imagery_terrain_draping
                        .after(imagery::poll_pending_imagery_tiles)
                        .after(terrain_gis::poll_pending_gis_terrain),
                    sync_gis_layer_visuals.after(sync_gis_imagery_terrain_draping),
                    tiles3d::poll_pending_tiles3d,
                    monomer::update_monomer_overlays,
                    tiles3d::update_tiles3d_lod_and_lighting
                        .after(monomer::update_monomer_overlays),
                    vector_gis::poll_pending_gis_vectors,
                ),
            )
            .add_systems(
                PostUpdate,
                tiles3d::record_tiles3d_gpu_only_mesh_telemetry
                    .after(bevy::asset::AssetEventSystems),
            );
    }
}

/// Automatically drapes active `GisImagery` textures onto co-located `GisTerrain` DEM meshes in the same slot
/// (eliminating green DEM occlusion and Y=0 flat-plane Z-fighting) while syncing `GIS层` visibility,
/// `地球颜色`, `估算法向`, `启用阴影`, `请求光照信息`, and live selection/hover highlights.
#[allow(clippy::too_many_lines)]
fn sync_gis_imagery_terrain_draping(
    mut commands: Commands,
    visual_registry: Option<Res<crate::registry::NodeVisualRegistry>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut terrains: Query<
        (
            Entity,
            &PendingGisTerrain,
            Has<NotShadowCaster>,
            &mut Visibility,
        ),
        Without<PendingImageryTile>,
    >,
    mut imageries: Query<(&PendingImageryTile, &mut Visibility), Without<PendingGisTerrain>>,
) {
    if terrains.is_empty() && imageries.is_empty() {
        return;
    }

    let resolve_gis_cfg = |slot: usize| -> GisLayerConfig {
        visual_registry
            .as_deref()
            .map_or_else(GisLayerConfig::default, |reg| reg.gis_layer_config(slot))
    };

    let mut active_drape_slots = HashSet::new();
    for (_, terrain, _, mut vis) in &mut terrains {
        let gis_cfg = resolve_gis_cfg(terrain.slot);
        let want_vis = if gis_cfg.visible && terrain.node_visible {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        if *vis != want_vis {
            *vis = want_vis;
        }
        if gis_cfg.visible && terrain.node_visible && terrain.default_material.is_some() {
            active_drape_slots.insert(terrain.slot);
        }
    }

    struct DrapedImageryAppearance {
        texture: Option<Handle<Image>>,
        base_color: Color,
        alpha_mode: AlphaMode,
        uv_transform: bevy::math::Affine2,
    }
    let mut slot_imagery_tex: HashMap<usize, DrapedImageryAppearance> = HashMap::new();

    for (img, mut vis) in &mut imageries {
        let gis_cfg = resolve_gis_cfg(img.slot);
        if !gis_cfg.visible || !img.layer_visible {
            if *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
            continue;
        }
        if let Some(mat) = materials.get(&img.material) {
            let uv_x = img.uv_repeat[0].clamp(0.05, 256.0);
            let uv_y = img.uv_repeat[1].clamp(0.05, 256.0);
            let uv_tf = if (uv_x - 1.0).abs() > 1e-4 || (uv_y - 1.0).abs() > 1e-4 {
                bevy::math::Affine2::from_scale(Vec2::new(uv_x, uv_y))
            } else {
                bevy::math::Affine2::IDENTITY
            };
            slot_imagery_tex
                .entry(img.slot)
                .or_insert_with(|| DrapedImageryAppearance {
                    texture: mat.base_color_texture.clone(),
                    base_color: mat.base_color,
                    alpha_mode: mat.alpha_mode,
                    uv_transform: uv_tf,
                });
        }
        let target_vis = if active_drape_slots.contains(&img.slot) {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };
        if *vis != target_vis {
            *vis = target_vis;
        }
    }

    for (terrain_entity, terrain, has_not_shadow_caster, _) in &terrains {
        let gis_cfg = resolve_gis_cfg(terrain.slot);
        // Sync `GIS层 -> 启用阴影` shadow casting on terrain without archetype thrashing.
        let want_suppress_shadow = !gis_cfg.shadows;
        if want_suppress_shadow && !has_not_shadow_caster {
            commands.entity(terrain_entity).try_insert(NotShadowCaster);
        } else if !want_suppress_shadow && has_not_shadow_caster {
            commands
                .entity(terrain_entity)
                .try_remove::<NotShadowCaster>();
        }

        let Some(mat_h) = terrain.default_material.as_ref() else {
            continue;
        };
        let live_rim = visual_registry
            .as_deref()
            .and_then(|reg| reg.resolve_live_highlight(terrain.slot, &terrain.node_id))
            .map(|(r, _)| r);
        let target_emissive = live_rim.map(|rim| {
            if rim > 0.8 {
                LinearRgba::rgb(0.05, 0.28, 0.55)
            } else if rim > 0.2 {
                LinearRgba::rgb(0.02, 0.14, 0.30)
            } else {
                LinearRgba::BLACK
            }
        });
        let target_unlit = !terrain.request_vertex_normals;
        let (target_roughness, target_reflectance) = if gis_cfg.enable_lighting {
            (0.52_f32, 0.68_f32)
        } else {
            (0.90_f32, 0.35_f32)
        };
        let target_globe_color = gis_cfg.effective_globe_color();

        let drape_target = slot_imagery_tex.get(&terrain.slot);
        let Some(cur_mat) = materials.get(mat_h) else {
            continue;
        };
        let emissive_dirty = target_emissive.is_some_and(|e| cur_mat.emissive != e);
        let lighting_dirty = cur_mat.unlit != target_unlit
            || (cur_mat.perceptual_roughness - target_roughness).abs() > 1e-4
            || (cur_mat.reflectance - target_reflectance).abs() > 1e-4;
        let drape_dirty = match drape_target {
            Some(drape) => {
                cur_mat.base_color_texture != drape.texture
                    || cur_mat.base_color != drape.base_color
                    || cur_mat.alpha_mode != drape.alpha_mode
                    || cur_mat.uv_transform != drape.uv_transform
            }
            None => {
                cur_mat.base_color_texture.is_some()
                    || cur_mat.base_color != target_globe_color
                    || cur_mat.alpha_mode != AlphaMode::Opaque
                    || cur_mat.uv_transform != bevy::math::Affine2::IDENTITY
            }
        };
        if !emissive_dirty && !lighting_dirty && !drape_dirty {
            continue;
        }
        let Some(mut t_mat) = materials.get_mut(mat_h) else {
            continue;
        };
        if let Some(emissive) = target_emissive
            && t_mat.emissive != emissive
        {
            t_mat.emissive = emissive;
        }
        if t_mat.unlit != target_unlit {
            t_mat.unlit = target_unlit;
        }
        if (t_mat.perceptual_roughness - target_roughness).abs() > 1e-4 {
            t_mat.perceptual_roughness = target_roughness;
        }
        if (t_mat.reflectance - target_reflectance).abs() > 1e-4 {
            t_mat.reflectance = target_reflectance;
        }
        if let Some(drape) = drape_target {
            if t_mat.base_color_texture != drape.texture {
                t_mat.base_color_texture = drape.texture.clone();
            }
            if t_mat.base_color != drape.base_color {
                t_mat.base_color = drape.base_color;
            }
            if t_mat.alpha_mode != drape.alpha_mode {
                t_mat.alpha_mode = drape.alpha_mode;
            }
            if t_mat.uv_transform != drape.uv_transform {
                t_mat.uv_transform = drape.uv_transform;
            }
        } else {
            if t_mat.base_color_texture.is_some() {
                t_mat.base_color_texture = None;
            }
            if t_mat.base_color != target_globe_color {
                t_mat.base_color = target_globe_color;
            }
            if t_mat.alpha_mode != AlphaMode::Opaque {
                t_mat.alpha_mode = AlphaMode::Opaque;
            }
            if t_mat.uv_transform != bevy::math::Affine2::IDENTITY {
                t_mat.uv_transform = bevy::math::Affine2::IDENTITY;
            }
        }
    }
}

/// Builds a `cols × rows` triangulated `LineList` wireframe grid for flat `GisImagery` planes.
#[must_use]
fn build_flat_wireframe_grid_mesh(width: f32, depth: f32, segments: u32) -> Mesh {
    let segs = segments.clamp(2, 64) as usize;
    let hw = (width * 0.5).max(0.5);
    let hd = (depth * 0.5).max(0.5);
    let cols = segs + 1;
    let mut positions = Vec::with_capacity(cols * cols);
    let mut normals = Vec::with_capacity(cols * cols);
    for r in 0..cols {
        let tz = r as f32 / segs as f32;
        let z = -hd + (2.0 * hd) * tz;
        for c in 0..cols {
            let tx = c as f32 / segs as f32;
            let x = -hw + (2.0 * hw) * tx;
            positions.push([x, 0.0, z]);
            normals.push([0.0, 1.0, 0.0]);
        }
    }
    let mut indices = Vec::with_capacity(segs * segs * 6 + segs * 4);
    for r in 0..cols {
        for c in 0..cols {
            let idx = (r * cols + c) as u32;
            if c + 1 < cols {
                indices.push(idx);
                indices.push(idx + 1);
            }
            if r + 1 < cols {
                indices.push(idx);
                indices.push(idx + cols as u32);
            }
            if c + 1 < cols && r + 1 < cols {
                indices.push(idx);
                indices.push(idx + cols as u32 + 1);
            }
        }
    }
    Mesh::new(PrimitiveTopology::LineList, RenderAssetUsages::default())
        .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
        .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
        .with_inserted_indices(Indices::U32(indices))
}

/// Builds a circular flat globe horizon disc mesh of `radius` centered at `(0, 0, 0)`.
#[must_use]
fn build_globe_disc_mesh(radius: f32, segments: u32) -> Mesh {
    let segs = segments.clamp(12, 96) as usize;
    let r = radius.max(100.0);
    let mut positions = Vec::with_capacity(segs + 1);
    let mut normals = Vec::with_capacity(segs + 1);
    let mut uvs = Vec::with_capacity(segs + 1);
    let mut indices = Vec::with_capacity(segs * 3);

    positions.push([0.0, 0.0, 0.0]);
    normals.push([0.0, 1.0, 0.0]);
    uvs.push([0.5, 0.5]);
    for i in 0..segs {
        let angle = (i as f32 / segs as f32) * std::f32::consts::TAU;
        let (s, c) = angle.sin_cos();
        positions.push([c * r, 0.0, s * r]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([0.5 + 0.5 * c, 0.5 + 0.5 * s]);
    }
    for i in 0..segs {
        let next = if i + 1 < segs { i + 2 } else { 1 };
        indices.extend_from_slice(&[0_u32, next as u32, (i + 1) as u32]);
    }
    Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_indices(Indices::U32(indices))
}

type GisTerrainOverlayQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static PendingGisTerrain,
        &'static Transform,
        Option<&'static GlobalTransform>,
        Option<&'static Aabb>,
    ),
    Without<GisGlobeBackdrop>,
>;

type GisImageryOverlayQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static PendingImageryTile,
        &'static Transform,
        Option<&'static GlobalTransform>,
    ),
    Without<GisGlobeBackdrop>,
>;

type GisGlobeBackdropQuery<'w, 's> = Query<
    'w,
    's,
    (
        Entity,
        &'static mut GisGlobeBackdrop,
        &'static mut Transform,
    ),
    (Without<PendingGisTerrain>, Without<PendingImageryTile>),
>;

#[derive(SystemParam)]
struct GisLayerVisualsParams<'w, 's> {
    commands: Commands<'w, 's>,
    visual_registry: Option<Res<'w, crate::registry::NodeVisualRegistry>>,
    meshes: Option<ResMut<'w, Assets<Mesh>>>,
    materials: Option<ResMut<'w, Assets<StandardMaterial>>>,
    terrains: GisTerrainOverlayQuery<'w, 's>,
    imageries: GisImageryOverlayQuery<'w, 's>,
    wireframes: Query<
        'w,
        's,
        (
            Entity,
            &'static mut GisWireframeOverlay,
            &'static mut Mesh3d,
        ),
    >,
    backdrops: GisGlobeBackdropQuery<'w, 's>,
    water_masks: Query<'w, 's, (Entity, &'static GisWaterMaskOverlay)>,
    split_dividers: Query<'w, 's, (Entity, &'static GisSplitDividerOverlay)>,
}

/// Synchronizes live `GIS层` overlays (`显示线框`, `地球颜色` globe backdrop, `显示水面` water mask,
/// and `启用分割线` comparison divider) across Editor, Preview, and standalone `/publish/`.
#[allow(clippy::too_many_lines)]
fn sync_gis_layer_visuals(mut params: GisLayerVisualsParams<'_, '_>) {
    let (Some(mut meshes), Some(mut materials)) = (params.meshes, params.materials) else {
        return;
    };

    let resolve_gis_cfg = |slot: usize| -> GisLayerConfig {
        params
            .visual_registry
            .as_deref()
            .map_or_else(GisLayerConfig::default, |reg| reg.gis_layer_config(slot))
    };

    struct DesiredWireframeSpec {
        slot: usize,
        mesh_revision: u64,
        source_mesh: Option<Handle<Mesh>>,
        span_xz: [f32; 2],
    }

    // Track active slots & targets for each overlay category.
    let mut terrain_active_slots: HashSet<usize> = HashSet::new();
    let mut desired_wireframes: HashMap<Entity, DesiredWireframeSpec> = HashMap::new();
    let mut desired_water_masks: HashMap<Entity, (usize, f32, f32, f32)> = HashMap::new();
    let mut desired_split_targets: HashMap<usize, (Entity, f32, f32)> = HashMap::new();
    let mut desired_backdrops: HashMap<usize, (Color, [f32; 2], f32)> = HashMap::new();

    for (entity, terrain, tf, gt, aabb) in &params.terrains {
        let gis_cfg = resolve_gis_cfg(terrain.slot);
        if !gis_cfg.visible || !terrain.node_visible {
            continue;
        }
        terrain_active_slots.insert(terrain.slot);
        let world_pos = gt.map_or(tf.translation, GlobalTransform::translation);
        let (min_local_y, max_local_y) = aabb.map_or((0.0, terrain.height_scale.max(1.0)), |b| {
            (b.min().y, b.max().y)
        });

        if gis_cfg.has_gis_folder || gis_cfg.has_explicit_globe_color {
            let y_level = world_pos.y + min_local_y - 3.5;
            let entry = desired_backdrops.entry(terrain.slot).or_insert((
                gis_cfg.effective_globe_color(),
                [world_pos.x, world_pos.z],
                y_level,
            ));
            entry.2 = entry.2.min(y_level);
        }

        if gis_cfg.wireframe {
            desired_wireframes.insert(
                entity,
                DesiredWireframeSpec {
                    slot: terrain.slot,
                    mesh_revision: terrain.mesh_revision,
                    source_mesh: Some(terrain.mesh_handle.clone()),
                    span_xz: [terrain.width, terrain.depth],
                },
            );
        }

        if terrain.request_water_mask {
            let span_y = (max_local_y - min_local_y).max(0.0);
            let water_y = if span_y > 0.05 {
                min_local_y + span_y * 0.42
            } else {
                min_local_y + 0.15
            };
            desired_water_masks.insert(
                entity,
                (terrain.slot, terrain.width, terrain.depth, water_y),
            );
        }

        if gis_cfg.split_enabled {
            desired_split_targets.entry(terrain.slot).or_insert((
                entity,
                terrain.depth,
                max_local_y + 0.35,
            ));
        }
    }

    for (entity, img, tf, gt) in &params.imageries {
        let gis_cfg = resolve_gis_cfg(img.slot);
        if !gis_cfg.visible || !img.layer_visible {
            continue;
        }
        let world_pos = gt.map_or(tf.translation, GlobalTransform::translation);

        if gis_cfg.has_gis_folder || gis_cfg.has_explicit_globe_color {
            let y_level = world_pos.y - 4.0;
            let entry = desired_backdrops.entry(img.slot).or_insert((
                gis_cfg.effective_globe_color(),
                [world_pos.x, world_pos.z],
                y_level,
            ));
            entry.2 = entry.2.min(y_level);
        }

        // Only attach flat imagery wireframe / split divider when no terrain is draping this slot.
        if !terrain_active_slots.contains(&img.slot) {
            if gis_cfg.wireframe {
                desired_wireframes.insert(
                    entity,
                    DesiredWireframeSpec {
                        slot: img.slot,
                        mesh_revision: 0,
                        source_mesh: None,
                        span_xz: [img.span_x, img.span_z],
                    },
                );
            }
            if gis_cfg.split_enabled {
                desired_split_targets
                    .entry(img.slot)
                    .or_insert((entity, img.span_z, 0.35));
            }
        }
    }

    // 1. Sync `GisWireframeOverlay` entities.
    let mut existing_wf_targets: HashSet<Entity> = HashSet::new();
    for (wf_entity, mut wf, mut wf_mesh) in &mut params.wireframes {
        if let Some(spec) = desired_wireframes.get(&wf.target) {
            existing_wf_targets.insert(wf.target);
            if wf.mesh_revision != spec.mesh_revision {
                let rebuilt = match spec.source_mesh.as_ref() {
                    Some(src_h) => meshes
                        .get(src_h)
                        .and_then(crate::shading::build_wireframe_edges_mesh),
                    None => Some(build_flat_wireframe_grid_mesh(
                        spec.span_xz[0],
                        spec.span_xz[1],
                        24,
                    )),
                };
                if let Some(next_mesh) = rebuilt {
                    wf_mesh.0 = meshes.add(next_mesh);
                    wf.mesh_revision = spec.mesh_revision;
                }
            }
        } else {
            params.commands.entity(wf_entity).try_despawn();
        }
    }
    for (target, spec) in desired_wireframes {
        if existing_wf_targets.contains(&target) {
            continue;
        }
        let line_mesh_opt = match spec.source_mesh.as_ref() {
            Some(src_h) => meshes
                .get(src_h)
                .and_then(crate::shading::build_wireframe_edges_mesh),
            None => Some(build_flat_wireframe_grid_mesh(
                spec.span_xz[0],
                spec.span_xz[1],
                24,
            )),
        };
        let Some(line_mesh) = line_mesh_opt else {
            continue;
        };
        let mesh_h = meshes.add(line_mesh);
        let mat_h = materials.add(StandardMaterial {
            base_color: Color::srgba(0.35, 0.90, 1.0, 0.92),
            unlit: true,
            cull_mode: None,
            ..default()
        });
        params.commands.spawn((
            Mesh3d(mesh_h),
            MeshMaterial3d(mat_h),
            Transform::from_xyz(0.0, 0.25, 0.0),
            Visibility::Inherited,
            RenderLayers::layer(spec.slot),
            NotShadowCaster,
            ChildOf(target),
            GisWireframeOverlay {
                slot: spec.slot,
                target,
                mesh_revision: spec.mesh_revision,
            },
        ));
    }

    // 2. Sync `GisGlobeBackdrop` entities (`GIS层 -> 地球颜色`).
    let mut existing_backdrop_slots: HashSet<usize> = HashSet::new();
    for (bd_entity, mut bd, mut bd_tf) in &mut params.backdrops {
        if let Some(&(target_col, center_xz, y_level)) = desired_backdrops.get(&bd.slot) {
            existing_backdrop_slots.insert(bd.slot);
            if bd.applied_color != target_col {
                if let Some(mut mat) = materials.get_mut(&bd.material) {
                    mat.base_color = target_col;
                }
                bd.applied_color = target_col;
            }
            if (bd.center_xz[0] - center_xz[0]).abs() > 1.0
                || (bd.center_xz[1] - center_xz[1]).abs() > 1.0
                || (bd.y_level - y_level).abs() > 0.25
            {
                bd.center_xz = center_xz;
                bd.y_level = y_level;
                bd_tf.translation = Vec3::new(center_xz[0], y_level, center_xz[1]);
            }
        } else {
            params.commands.entity(bd_entity).try_despawn();
        }
    }
    for (slot, (target_col, center_xz, y_level)) in desired_backdrops {
        if existing_backdrop_slots.contains(&slot) {
            continue;
        }
        let disc_mesh = meshes.add(build_globe_disc_mesh(16_000.0, 48));
        let disc_mat = materials.add(StandardMaterial {
            base_color: target_col,
            perceptual_roughness: 0.95,
            metallic: 0.0,
            double_sided: true,
            cull_mode: None,
            ..default()
        });
        params.commands.spawn((
            Mesh3d(disc_mesh),
            MeshMaterial3d(disc_mat.clone()),
            Transform::from_xyz(center_xz[0], y_level, center_xz[1]),
            Visibility::Inherited,
            RenderLayers::layer(slot),
            NotShadowCaster,
            GisGlobeBackdrop {
                slot,
                applied_color: target_col,
                center_xz,
                y_level,
                material: disc_mat,
            },
        ));
    }

    // 3. Sync `GisWaterMaskOverlay` entities (`gis-terrain -> 显示水面`).
    let mut existing_water_targets: HashSet<Entity> = HashSet::new();
    for (wm_entity, wm) in &params.water_masks {
        if let Some(&(_, w, d, wy)) = desired_water_masks.get(&wm.target)
            && (wm.width - w).abs() < 0.5
            && (wm.depth - d).abs() < 0.5
            && (wm.water_y - wy).abs() < 0.25
        {
            existing_water_targets.insert(wm.target);
        } else {
            params.commands.entity(wm_entity).try_despawn();
        }
    }
    for (target, (slot, w, d, wy)) in desired_water_masks {
        if existing_water_targets.contains(&target) {
            continue;
        }
        let water_mesh = meshes.add(Plane3d::default().mesh().size(w.max(2.0), d.max(2.0)));
        let water_mat = materials.add(StandardMaterial {
            base_color: Color::srgba(0.06, 0.36, 0.58, 0.68),
            perceptual_roughness: 0.08,
            metallic: 0.22,
            reflectance: 0.92,
            alpha_mode: AlphaMode::Blend,
            double_sided: true,
            cull_mode: None,
            ..default()
        });
        params.commands.spawn((
            Mesh3d(water_mesh),
            MeshMaterial3d(water_mat),
            Transform::from_xyz(0.0, wy, 0.0),
            Visibility::Inherited,
            RenderLayers::layer(slot),
            NotShadowCaster,
            ChildOf(target),
            GisWaterMaskOverlay {
                slot,
                target,
                width: w,
                depth: d,
                water_y: wy,
            },
        ));
    }

    // 4. Sync `GisSplitDividerOverlay` entities (`GIS层 -> 启用分割线`).
    let mut existing_split_targets: HashSet<(usize, Entity)> = HashSet::new();
    for (sp_entity, sp) in &params.split_dividers {
        if desired_split_targets
            .get(&sp.slot)
            .is_some_and(|&(t, _, _)| t == sp.target)
        {
            existing_split_targets.insert((sp.slot, sp.target));
        } else {
            params.commands.entity(sp_entity).try_despawn();
        }
    }
    for (slot, (target, depth_span, y_top)) in desired_split_targets {
        if existing_split_targets.contains(&(slot, target)) {
            continue;
        }
        let ribbon_w = (depth_span * 0.0025).clamp(0.4, 8.0);
        let divider_mesh = meshes.add(Cuboid::new(ribbon_w, 0.4, depth_span.max(10.0)));
        let divider_mat = materials.add(StandardMaterial {
            base_color: Color::srgba(0.22, 0.88, 1.0, 0.95),
            emissive: LinearRgba::rgb(0.25, 0.9, 1.0),
            unlit: true,
            ..default()
        });
        params.commands.spawn((
            Mesh3d(divider_mesh),
            MeshMaterial3d(divider_mat),
            Transform::from_xyz(0.0, y_top, 0.0),
            Visibility::Inherited,
            RenderLayers::layer(slot),
            NotShadowCaster,
            ChildOf(target),
            GisSplitDividerOverlay { slot, target },
        ));
    }
}

/// Triangulates a flat `[x0, y0, x1, y1, ...]` 2D polygon (with optional `hole_indices`) via `earcutr`.
///
/// # Errors
/// Returns an [`earcutr::Error`] if `coords_xy` cannot be triangulated cleanly.
pub fn triangulate_polygon_2d(
    coords_xy: &[f64],
    hole_indices: &[usize],
) -> Result<Vec<usize>, earcutr::Error> {
    if coords_xy.len() < 6
        || !coords_xy.len().is_multiple_of(2)
        || !coords_xy.iter().all(|v| v.is_finite())
    {
        return Ok(Vec::new());
    }
    earcutr::earcut(coords_xy, hole_indices, 2)
}

/// Spawns `GisImagery`, `GisTerrain`, `Tiles3d`, or `GisVector` nodes into the active Bevy world.
pub fn spawn_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    match ctx.node.kind {
        TwinNodeKind::GisImagery => imagery::spawn_gis_imagery_node(ctx),
        TwinNodeKind::GisTerrain => terrain_gis::spawn_gis_terrain_node(ctx),
        TwinNodeKind::Tiles3d => tiles3d::spawn_tiles3d_node(ctx),
        TwinNodeKind::GisVector => vector_gis::spawn_gis_vector_node(ctx),
        _ => NodeSpawnOutcome::FallbackProxy,
    }
}

#[cfg(test)]
mod tests {
    use bevy::camera::visibility::RenderLayers;
    use digitaltwin_scene::{
        TwinGisImageryProvider, TwinGisProjection, TwinGisTerrainProvider, TwinGisVectorFormat,
        TwinMonomerZone, TwinNodeKind, TwinNodePayload, TwinSceneDocument, TwinSceneNode,
        TwinTerrainFlattenZone,
    };

    use super::*;
    use crate::{env::SlotSurfaceModifiers, registry::NodeVisualRegistry};

    #[test]
    fn spawns_all_four_gis_node_kinds_via_gis_plugin() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        let twin_doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();

        let nodes = vec![
            TwinSceneNode {
                id: "img-1".to_owned(),
                kind: TwinNodeKind::GisImagery,
                payload: Some(TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::Preset,
                    preset_id: Some("satellite".to_owned()),
                    url_template: None,
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 18,
                    level0_tiles_x: 1,
                    level0_tiles_y: 1,
                    west_deg: -180.0,
                    south_deg: -85.0,
                    east_deg: 180.0,
                    north_deg: 85.0,
                    opacity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    saturation: 1.0,
                    is_test_imagery: false,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "trn-1".to_owned(),
                kind: TwinNodeKind::GisTerrain,
                payload: Some(TwinNodePayload::GisTerrain {
                    provider: TwinGisTerrainProvider::CesiumTerrain,
                    preset_id: Some("world".to_owned()),
                    url: None,
                    asset_id: None,
                    flatten_zones: vec![TwinTerrainFlattenZone {
                        id: "fz-1".to_owned(),
                        name: "Flat".to_owned(),
                        polygon: vec![
                            [-5.0, 0.0, -5.0],
                            [5.0, 0.0, -5.0],
                            [5.0, 0.0, 5.0],
                            [-5.0, 0.0, 5.0],
                        ],
                        height_offset: 3.0,
                    }],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "tiles-1".to_owned(),
                kind: TwinNodeKind::Tiles3d,
                payload: Some(TwinNodePayload::Tiles3d {
                    tileset_url: "/kits/assets/tileset.json".to_owned(),
                    lon_offset: 0.0,
                    lat_offset: 0.0,
                    height_offset: 0.0,
                    opacity: 1.0,
                    exposure: 1.0,
                    independent_lighting: false,
                    env_intensity: 1.0,
                    sun_intensity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    value: 1.0,
                    saturation: 1.0,
                    skip_levels: true,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    image_roughness: 16.0,
                    cache_mb: 256,
                    color_rules: Vec::new(),
                    monomers: vec![TwinMonomerZone {
                        id: "mono-1".to_owned(),
                        name: "Bldg 1".to_owned(),
                        polygon: vec![
                            [-2.0, 0.0, -2.0],
                            [2.0, 0.0, -2.0],
                            [2.0, 0.0, 2.0],
                            [-2.0, 0.0, 2.0],
                        ],
                        ..TwinMonomerZone::default()
                    }],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "vec-1".to_owned(),
                kind: TwinNodeKind::GisVector,
                payload: Some(TwinNodePayload::GisVector {
                    format: TwinGisVectorFormat::GeoJson,
                    url: "/kits/assets/sample.geojson".to_owned(),
                    overlay_color: "#38bdf8".to_owned(),
                    clickable: true,
                    selected_color: "#facc15".to_owned(),
                    decimal_precision: 6,
                    height_property: Some("height".to_owned()),
                    show_label: true,
                    label_template: Some("{name}".to_owned()),
                    disable_depth_test: false,
                    extrude_scale: 1.0,
                }),
                ..TwinSceneNode::default()
            },
        ];

        for node in &nodes {
            let outcome = app.world_mut().resource_scope(
                |world, mut visual_registry: Mut<NodeVisualRegistry>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                let mut commands = world.commands();
                                let mut ctx = NodeSpawnContext {
                                    slot: 0,
                                    render_layer: RenderLayers::layer(0),
                                    node,
                                    twin_doc: &twin_doc,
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
                                    materials: &mut materials,
                                    binary_hub: None,
                                    visual_registry: &mut visual_registry,
                                    fx_diagnostics: None,
                                };
                                let out = spawn_node(&mut ctx);
                                commands.spawn_empty().despawn(); // flush not needed, world.flush below
                                out
                            },
                        )
                    })
                },
            );
            assert_eq!(outcome, NodeSpawnOutcome::Handled);
        }

        app.update();

        let reg = app.world().resource::<NodeVisualRegistry>();
        for id in ["img-1", "trn-1", "tiles-1", "vec-1"] {
            let rec = reg.get(0, id).expect("node registered in visual registry");
            assert!(rec.root_entity.is_some());
            assert!(rec.world_bounds.is_some());
        }
        assert_eq!(
            reg.get(0, "tiles-1").expect("tiles3d").monomer_ids,
            vec!["mono-1".to_owned()]
        );
    }

    #[test]
    fn gis_plugin_lod_hides_leaf_at_far_distance_with_non_culling_monomer_zone() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        app.world_mut().spawn((
            Camera3d::default(),
            Projection::Perspective(PerspectiveProjection::default()),
            GlobalTransform::from_xyz(0.0, 0.0, 10_000.0),
        ));

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        app.world_mut().spawn(MonomerZoneEntity {
            slot: 0,
            node_id: "tiles-lod-mono".to_owned(),
            monomer_id: "zone-1".to_owned(),
            polygon_xz: vec![
                [-2.0, 0.0, -2.0],
                [2.0, 0.0, -2.0],
                [2.0, 0.0, 2.0],
                [-2.0, 0.0, 2.0],
            ],
            cull: false,
            flatten: false,
            height_offset: 0.0,
            listen_hover: false,
            cull_precision: 1.0,
            base_color: Color::WHITE,
            material: mat_handle,
            selected: false,
            hovered: false,
        });

        let coarse = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    geometric_error: 32.0,
                    depth: 0,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: false,
                },
            ))
            .id();
        let leaf = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-lod-mono".to_owned(),
                    geometric_error: 0.0,
                    depth: 1,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ))
            .id();

        app.update();

        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "coarse tile must remain Inherited at 10,000 m when monomer cull is false"
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden,
            "leaf tile must remain Hidden by LOD at 10,000 m even when monomer cull is false"
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            1
        );
    }

    #[test]
    fn gis_plugin_monomer_cull_toggle_composes_with_lod_at_far_and_near_distances() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        let cam = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                Projection::Perspective(PerspectiveProjection::default()),
                GlobalTransform::from_xyz(0.0, 0.0, 10_000.0),
            ))
            .id();

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let zone = app
            .world_mut()
            .spawn(MonomerZoneEntity {
                slot: 0,
                node_id: "tiles-compose".to_owned(),
                monomer_id: "zone-compose".to_owned(),
                polygon_xz: vec![
                    [-2.0, 0.0, -2.0],
                    [2.0, 0.0, -2.0],
                    [2.0, 0.0, 2.0],
                    [-2.0, 0.0, 2.0],
                ],
                cull: true,
                flatten: false,
                height_offset: 0.0,
                listen_hover: false,
                cull_precision: 1.0,
                base_color: Color::WHITE,
                material: mat_handle,
                selected: false,
                hovered: false,
            })
            .id();

        let coarse = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    geometric_error: 32.0,
                    depth: 0,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: false,
                },
            ))
            .id();
        let leaf = app
            .world_mut()
            .spawn((
                Transform::from_xyz(0.5, 0.0, 0.5),
                GlobalTransform::IDENTITY,
                Visibility::Inherited,
                Tiles3dChildMeshMarker {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    base_local_pos: Vec3::new(0.5, 0.0, 0.5),
                    base_local_scale: Vec3::ONE,
                    monomer_culled: false,
                },
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-compose".to_owned(),
                    geometric_error: 0.0,
                    depth: 1,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: tiles3d::Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ))
            .id();

        // Far distance, cull = true: both coarse and leaf hidden; 0 active draw calls
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            0
        );

        // Far distance, cull = false: coarse toggles Hidden -> Inherited, leaf stays Hidden by LOD
        app.world_mut()
            .entity_mut(zone)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .cull = false;
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "coarse must restore to Inherited at far distance when cull toggles off"
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden,
            "leaf must stay Hidden by LOD at far distance when cull toggles off"
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            1
        );

        // Near distance (20 m), cull = true: both hidden again
        *app.world_mut()
            .entity_mut(cam)
            .get_mut::<GlobalTransform>()
            .expect("cam tf") = GlobalTransform::from_xyz(0.0, 0.0, 20.0);
        app.world_mut()
            .entity_mut(zone)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .cull = true;
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Hidden
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            0
        );

        // Near distance (20 m), cull = false: leaf toggles Hidden -> Inherited, coarse stays Hidden by LOD
        app.world_mut()
            .entity_mut(zone)
            .get_mut::<MonomerZoneEntity>()
            .expect("zone")
            .cull = false;
        app.update();
        assert_eq!(
            *app.world().entity(coarse).get::<Visibility>().expect("vis"),
            Visibility::Hidden,
            "coarse must stay Hidden by LOD at near distance when cull toggles off"
        );
        assert_eq!(
            *app.world().entity(leaf).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "leaf must restore to Inherited at near distance when cull toggles off"
        );
        assert_eq!(
            app.world()
                .resource::<Tiles3dRuntimeStats>()
                .active_draw_calls,
            1
        );
    }

    #[test]
    fn sync_gis_imagery_terrain_draping_skips_get_mut_on_idle_frames() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), GisPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<Image>()
            .init_resource::<NodeVisualRegistry>();

        let twin_doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();
        let nodes = [
            TwinSceneNode {
                id: "img-drape".to_owned(),
                kind: TwinNodeKind::GisImagery,
                payload: Some(TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::Preset,
                    preset_id: Some("satellite".to_owned()),
                    url_template: None,
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 18,
                    level0_tiles_x: 1,
                    level0_tiles_y: 1,
                    west_deg: -180.0,
                    south_deg: -85.0,
                    east_deg: 180.0,
                    north_deg: 85.0,
                    opacity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    saturation: 1.0,
                    is_test_imagery: false,
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "trn-drape".to_owned(),
                kind: TwinNodeKind::GisTerrain,
                payload: Some(TwinNodePayload::GisTerrain {
                    provider: TwinGisTerrainProvider::CesiumTerrain,
                    preset_id: Some("world".to_owned()),
                    url: None,
                    asset_id: None,
                    flatten_zones: Vec::new(),
                }),
                ..TwinSceneNode::default()
            },
        ];

        for node in &nodes {
            let outcome = app.world_mut().resource_scope(
                |world, mut visual_registry: Mut<NodeVisualRegistry>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                let mut commands = world.commands();
                                let mut ctx = NodeSpawnContext {
                                    slot: 0,
                                    render_layer: RenderLayers::layer(0),
                                    node,
                                    twin_doc: &twin_doc,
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
                                    materials: &mut materials,
                                    binary_hub: None,
                                    visual_registry: &mut visual_registry,
                                    fx_diagnostics: None,
                                };
                                spawn_node(&mut ctx)
                            },
                        )
                    })
                },
            );
            assert_eq!(outcome, NodeSpawnOutcome::Handled);
            app.world_mut().flush();
        }

        // Tick 1 + 2: poll imagery/terrain and apply initial draping onto terrain material.
        app.update();
        app.update();

        let terrain_mat_id = {
            let mut q = app.world_mut().query::<&PendingGisTerrain>();
            q.iter(app.world())
                .find_map(|t| t.default_material.as_ref().map(Handle::id))
                .expect("terrain default_material")
        };
        assert!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(terrain_mat_id)
                .expect("terrain mat")
                .base_color_texture
                .is_some(),
            "imagery texture must be draped onto co-located terrain"
        );

        // Advance cursor past initial setup events, then verify an idle tick emits ZERO Modified events.
        let mut cursor = app
            .world()
            .resource::<Messages<AssetEvent<StandardMaterial>>>()
            .get_cursor();
        let _ = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .count();

        app.update();
        let idle_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == terrain_mat_id));
        assert!(
            !idle_modified,
            "idle GIS draping frame must not emit AssetEvent::Modified for unchanged terrain material"
        );
    }

    #[test]
    fn gis_map_filter_applies_all_seven_channels_and_clamps_nan() {
        let neutral = GisMapFilter {
            enabled: true,
            ..GisMapFilter::default()
        };
        assert!(neutral.is_identity());
        assert_eq!(neutral.apply_srgb(0.8, 0.3, 0.2), (0.8, 0.3, 0.2));

        let gray = GisMapFilter {
            enabled: true,
            grayscale: 100.0,
            ..GisMapFilter::default()
        };
        assert!(!gray.is_identity());
        let (gr, gg, gb) = gray.apply_srgb(0.9, 0.2, 0.1);
        assert!((gr - gg).abs() < 1e-4 && (gg - gb).abs() < 1e-4);

        let inv = GisMapFilter {
            enabled: true,
            invert: 100.0,
            ..GisMapFilter::default()
        };
        let (ir, ig, ib) = inv.apply_srgb(0.8, 0.25, 0.1);
        assert!((ir - 0.2).abs() < 1e-4 && (ig - 0.75).abs() < 1e-4 && (ib - 0.9).abs() < 1e-4);

        let sep = GisMapFilter {
            enabled: true,
            sepia: 100.0,
            ..GisMapFilter::default()
        };
        let (sr, sg, sb) = sep.apply_srgb(0.5, 0.5, 0.5);
        assert!(
            sr > sg && sg > sb,
            "sepia must warm grays: ({sr},{sg},{sb})"
        );

        let hue_pos = GisMapFilter {
            enabled: true,
            hue_rotate: 180.0,
            ..GisMapFilter::default()
        };
        let hue_neg = GisMapFilter {
            enabled: true,
            hue_rotate: -180.0,
            ..GisMapFilter::default()
        };
        assert_eq!(
            hue_pos.apply_srgb(0.9, 0.2, 0.1),
            hue_neg.apply_srgb(0.9, 0.2, 0.1)
        );
        let (hr, _, hb) = hue_pos.apply_srgb(0.9, 0.2, 0.1);
        assert!(hb > hr, "180deg hue rotate of red must shift toward cyan");

        let bright_contrast = GisMapFilter {
            enabled: true,
            saturate: 200.0,
            brightness: 150.0,
            contrast: 140.0,
            ..GisMapFilter::default()
        };
        let (br, _, _) = bright_contrast.apply_srgb(0.6, 0.3, 0.2);
        assert!(br > 0.8);

        let nan_filter = GisMapFilter {
            enabled: true,
            grayscale: f32::NAN,
            invert: f32::INFINITY,
            sepia: f32::NEG_INFINITY,
            hue_rotate: f32::NAN,
            saturate: f32::NAN,
            brightness: f32::NAN,
            contrast: f32::NAN,
        };
        let (nr, ng, nb) = nan_filter.apply_srgb(0.5, 0.4, 0.3);
        assert!(nr.is_finite() && ng.is_finite() && nb.is_finite());
    }

    #[test]
    #[allow(clippy::too_many_lines)]
    fn gis_layer_controls_drive_live_filter_wireframe_globe_color_lighting_shadows_and_water_mask()
    {
        use crate::asset_hub::BinaryAssetHub;
        use digitaltwin_scene::TwinPropValue;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();

        let img_url = "/kits/whaletwin/assets/test-gis-live.png";
        let mut hub = BinaryAssetHub::default();
        let mut gis_folder = TwinSceneNode {
            id: "group-gis".to_owned(),
            name: "GIS层".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        gis_folder.extra_props.insert(
            "folderRole".to_owned(),
            TwinPropValue::Str("gis".to_owned()),
        );
        gis_folder.extra_props.insert(
            "globeColor".to_owned(),
            TwinPropValue::Str("#0b1628".to_owned()),
        );

        let img_node = TwinSceneNode {
            id: "gis-imagery-arcgis".to_owned(),
            parent_id: Some("group-gis".to_owned()),
            kind: TwinNodeKind::GisImagery,
            visible: true,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::ArcGis,
                preset_id: None,
                url_template: Some(img_url.to_owned()),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: TwinGisProjection::WebMercator,
                max_lod: 18,
                level0_tiles_x: 1,
                level0_tiles_y: 1,
                west_deg: -180.0,
                south_deg: -85.0,
                east_deg: 180.0,
                north_deg: 85.0,
                opacity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..TwinSceneNode::default()
        };
        let mut terr_node = TwinSceneNode {
            id: "gis-terrain-cesium".to_owned(),
            parent_id: Some("group-gis".to_owned()),
            kind: TwinNodeKind::GisTerrain,
            visible: true,
            scale: [1.0, 1.0, 1.0],
            payload: Some(TwinNodePayload::GisTerrain {
                provider: TwinGisTerrainProvider::CesiumTerrain,
                preset_id: None,
                url: None,
                asset_id: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        terr_node
            .extra_props
            .insert("width".to_owned(), TwinPropValue::Float(3200.0));
        terr_node
            .extra_props
            .insert("depth".to_owned(), TwinPropValue::Float(3200.0));
        terr_node
            .extra_props
            .insert("subdivisions".to_owned(), TwinPropValue::Int(16));
        terr_node
            .extra_props
            .insert("requestVertexNormals".to_owned(), TwinPropValue::Bool(true));
        terr_node
            .extra_props
            .insert("requestWaterMask".to_owned(), TwinPropValue::Bool(false));

        let twin_doc = TwinSceneDocument {
            nodes: vec![gis_folder, img_node.clone(), terr_node.clone()],
            ..TwinSceneDocument::default()
        };
        // Pre-mark readback intent and ingest a crisp 4x4 red-tinted tile ([220, 40, 20, 255]).
        let mut doc_with_filter_intent = twin_doc.clone();
        doc_with_filter_intent.nodes[0]
            .extra_props
            .insert("useFilter".to_owned(), TwinPropValue::Bool(true));
        doc_with_filter_intent.nodes[0]
            .extra_props
            .insert("filterInvert".to_owned(), TwinPropValue::Float(100.0));
        hub.sync_scene_texture_intents(0, &doc_with_filter_intent);
        let mut pending_bin = HashMap::new();
        let tile_rgba: Vec<u8> = [220_u8, 40, 20, 255].repeat(16);
        let pending_rgba = HashMap::from([(img_url.to_owned(), (4_u32, 4_u32, tile_rgba))]);
        {
            let mut images = app.world_mut().resource_mut::<Assets<Image>>();
            hub.ingest_pending_assets(&mut pending_bin, &pending_rgba, None, &mut images);
        }
        app.insert_resource(hub);

        let mat_map = HashMap::new();
        for node in [&img_node, &terr_node] {
            let outcome = app.world_mut().resource_scope(
                |world, mut visual_registry: Mut<NodeVisualRegistry>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                world.resource_scope(|world, hub: Mut<BinaryAssetHub>| {
                                    let mut commands = world.commands();
                                    let mut ctx = NodeSpawnContext {
                                        slot: 0,
                                        render_layer: RenderLayers::layer(0),
                                        node,
                                        twin_doc: &twin_doc,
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
                                        materials: &mut materials,
                                        binary_hub: Some(&hub),
                                        visual_registry: &mut visual_registry,
                                        fx_diagnostics: None,
                                    };
                                    spawn_node(&mut ctx)
                                })
                            },
                        )
                    })
                },
            );
            assert_eq!(outcome, NodeSpawnOutcome::Handled);
            app.world_mut().flush();
        }

        app.update();
        app.update();

        // 1. Verify terrain honored `extra_props["width"|"depth"] == 3200.0` and globe backdrop spawned.
        let (terrain_entity, terrain_mat_h) = {
            let mut q = app.world_mut().query::<(Entity, &PendingGisTerrain)>();
            let (e, t) = q.single(app.world()).expect("single terrain");
            assert!((t.width - 3200.0).abs() < 1e-2);
            assert!((t.depth - 3200.0).abs() < 1e-2);
            (e, t.default_material.clone().expect("default terrain mat"))
        };
        {
            let mut q = app.world_mut().query::<&GisGlobeBackdrop>();
            assert_eq!(q.iter(app.world()).count(), 1, "globe backdrop must spawn");
        }

        // 2. Enable `地图滤镜` (`invert: 100%`) + `splitEnabled: true` + `wireframe: true` + `enableLighting: true` + `shadows: true` live.
        let live_cfg = GisLayerConfig {
            has_gis_folder: true,
            visible: true,
            globe_color: Color::srgb(1.0, 0.2, 0.0),
            has_explicit_globe_color: true,
            wireframe: true,
            enable_lighting: true,
            shadows: true,
            depth_test_against_terrain: true,
            split_enabled: true,
            filter: GisMapFilter {
                enabled: true,
                invert: 100.0,
                ..GisMapFilter::default()
            },
        };
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_gis_layer_config(0, live_cfg);
        app.update();
        app.update();

        // Check split-filtered draped texture: left pixel (x=0) stays unfiltered [220,40,20],
        // right pixel (x=2) is inverted [35,215,235].
        let tex_h = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&terrain_mat_h)
            .and_then(|m| m.base_color_texture.clone())
            .expect("draped texture");
        let graded_img = app
            .world()
            .resource::<Assets<Image>>()
            .get(&tex_h)
            .expect("graded image");
        let data = graded_img.data.as_ref().expect("rgba data");
        assert_eq!(&data[0..3], &[220, 40, 20], "left split pixel unfiltered");
        assert_eq!(
            &data[8..11],
            &[35, 215, 235],
            "right split pixel must be 100% inverted"
        );

        // Check `显示线框` LineList child overlay (WebGPU requires depth_bias == 0.0 on LineList!) and `启用分割线` divider spawned.
        {
            let mut q_wf = app.world_mut().query::<(
                &GisWireframeOverlay,
                &Mesh3d,
                &MeshMaterial3d<StandardMaterial>,
            )>();
            let (wf, wf_m, wf_mat) = q_wf.single(app.world()).expect("wireframe overlay");
            assert_eq!(wf.target, terrain_entity);
            let line_mesh = app
                .world()
                .resource::<Assets<Mesh>>()
                .get(&wf_m.0)
                .expect("wireframe mesh");
            assert_eq!(line_mesh.primitive_topology(), PrimitiveTopology::LineList);
            let line_mat = app
                .world()
                .resource::<Assets<StandardMaterial>>()
                .get(&wf_mat.0)
                .expect("wireframe material");
            assert_eq!(
                line_mat.depth_bias, 0.0,
                "WebGPU validation forbids non-zero depthBias on PrimitiveTopology::LineList"
            );
        }
        {
            let mut q_sp = app.world_mut().query::<&GisSplitDividerOverlay>();
            assert_eq!(
                q_sp.iter(app.world()).count(),
                1,
                "split divider must spawn"
            );
        }
        // Check `估算法向` & `启用阴影` on terrain.
        {
            let mat = app
                .world()
                .resource::<Assets<StandardMaterial>>()
                .get(&terrain_mat_h)
                .expect("terrain mat");
            assert!(!mat.unlit);
            assert!((mat.perceptual_roughness - 0.52).abs() < 1e-3);
            assert!(
                app.world()
                    .entity(terrain_entity)
                    .get::<NotShadowCaster>()
                    .is_none(),
                "shadows=true must remove NotShadowCaster"
            );
        }

        // 3. Toggle `request_water_mask = true`, `request_vertex_normals = false`, disable imagery -> check globeColor & water mask.
        {
            let mut t = app
                .world_mut()
                .entity_mut(terrain_entity)
                .into_mut::<PendingGisTerrain>()
                .expect("PendingGisTerrain");
            t.request_water_mask = true;
            t.request_vertex_normals = false;
        }
        {
            let mut q_img = app.world_mut().query::<&mut PendingImageryTile>();
            for mut img in q_img.iter_mut(app.world_mut()) {
                img.layer_visible = false;
            }
        }
        let no_filter_globe_cfg = GisLayerConfig {
            wireframe: false,
            split_enabled: false,
            shadows: false,
            filter: GisMapFilter::default(),
            ..live_cfg
        };
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_gis_layer_config(0, no_filter_globe_cfg);
        app.update();
        app.update();

        {
            let mut q_wf = app.world_mut().query::<&GisWireframeOverlay>();
            assert_eq!(
                q_wf.iter(app.world()).count(),
                0,
                "wireframe=false must despawn overlay"
            );
            let mut q_sp = app.world_mut().query::<&GisSplitDividerOverlay>();
            assert_eq!(
                q_sp.iter(app.world()).count(),
                0,
                "split=false must despawn divider"
            );
            let mut q_wm = app.world_mut().query::<&GisWaterMaskOverlay>();
            assert_eq!(
                q_wm.iter(app.world()).count(),
                1,
                "requestWaterMask=true must spawn water mask"
            );
        }
        {
            let mat = app
                .world()
                .resource::<Assets<StandardMaterial>>()
                .get(&terrain_mat_h)
                .expect("terrain mat");
            assert!(mat.base_color_texture.is_none());
            assert!(mat.unlit, "requestVertexNormals=false must set unlit=true");
            assert_eq!(
                mat.base_color,
                Color::srgb(1.0, 0.2, 0.0),
                "hidden imagery must reveal globeColor on terrain"
            );
            assert!(
                app.world()
                    .entity(terrain_entity)
                    .get::<NotShadowCaster>()
                    .is_some(),
                "shadows=false must restore NotShadowCaster"
            );
        }
    }

    #[test]
    fn gis_imagery_level0_xy_propagates_uv_transform_and_repeat_sampler_onto_draped_terrain() {
        use bevy::image::{ImageAddressMode, ImageSampler};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), GisPlugin));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<Image>()
            .init_resource::<NodeVisualRegistry>();

        let mut img_node = TwinSceneNode {
            id: "img-l0".to_owned(),
            kind: TwinNodeKind::GisImagery,
            visible: true,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::ArcGis,
                preset_id: None,
                url_template: Some("/kits/whaletwin/assets/gis-base-arcgis-120-30.webp".to_owned()),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: TwinGisProjection::WebMercator,
                max_lod: 18,
                level0_tiles_x: 2,
                level0_tiles_y: 3,
                west_deg: -180.0,
                south_deg: -85.0,
                east_deg: 180.0,
                north_deg: 85.0,
                opacity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..TwinSceneNode::default()
        };
        img_node
            .extra_props
            .insert("uvRepeat".to_owned(), TwinPropValue::Float(1.0));
        let terr_node = TwinSceneNode {
            id: "trn-l0".to_owned(),
            kind: TwinNodeKind::GisTerrain,
            visible: true,
            payload: Some(TwinNodePayload::GisTerrain {
                provider: TwinGisTerrainProvider::CesiumTerrain,
                preset_id: None,
                url: None,
                asset_id: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };
        let twin_doc = TwinSceneDocument {
            nodes: vec![img_node.clone(), terr_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        for node in [&img_node, &terr_node] {
            let outcome = app.world_mut().resource_scope(
                |world, mut visual_registry: Mut<NodeVisualRegistry>| {
                    world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                        world.resource_scope(
                            |world, mut materials: Mut<Assets<StandardMaterial>>| {
                                let mut commands = world.commands();
                                let mut ctx = NodeSpawnContext {
                                    slot: 0,
                                    render_layer: RenderLayers::layer(0),
                                    node,
                                    twin_doc: &twin_doc,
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
                                    materials: &mut materials,
                                    binary_hub: None,
                                    visual_registry: &mut visual_registry,
                                    fx_diagnostics: None,
                                };
                                spawn_node(&mut ctx)
                            },
                        )
                    })
                },
            );
            assert_eq!(outcome, NodeSpawnOutcome::Handled);
            app.world_mut().flush();
        }

        app.update();
        app.update();

        let terrain_mat_h = {
            let mut q = app.world_mut().query::<&PendingGisTerrain>();
            q.single(app.world())
                .expect("single terrain")
                .default_material
                .clone()
                .expect("terrain mat")
        };
        let mat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&terrain_mat_h)
            .expect("terrain mat asset");
        assert_eq!(
            mat.uv_transform,
            bevy::math::Affine2::from_scale(Vec2::new(2.0, 3.0)),
            "level0TilesX=2, level0TilesY=3 must propagate uv_transform onto draped terrain"
        );
        let tex_h = mat.base_color_texture.as_ref().expect("draped texture");
        let img = app
            .world()
            .resource::<Assets<Image>>()
            .get(tex_h)
            .expect("draped image");
        assert!(
            matches!(
                &img.sampler,
                ImageSampler::Descriptor(d)
                    if d.address_mode_u == ImageAddressMode::Repeat
                        && d.address_mode_v == ImageAddressMode::Repeat
            ),
            "tiled GIS imagery with uv_repeat > 1 must configure Repeat sampler"
        );
    }
}
