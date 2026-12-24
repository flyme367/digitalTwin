//! GIS Imagery multi-layer tile URL expansion, projections (`WebMercator` `±85°`, `PlateCarree`,
//! `CustomLocal`), `bottomImaLayer`/`map` kit options (`P34`/`P35`), and ENU tile rendering (`F10.1`, `U7.2`).

use std::{collections::VecDeque, f64::consts::FRAC_PI_4};

use bevy::{
    asset::RenderAssetUsages,
    camera::visibility::RenderLayers,
    image::{ImageAddressMode, ImageFilterMode, ImageSampler, ImageSamplerDescriptor},
    light::NotShadowCaster,
    mesh::{Indices, PrimitiveTopology},
    platform::collections::{HashMap, HashSet},
    prelude::*,
    render::render_resource::{Extent3d, TextureDimension, TextureFormat},
};
use digitaltwin_scene::{
    TwinGisImageryProvider, TwinGisProjection, TwinNodePayload, TwinPropValue, TwinSceneNode,
    clamp_web_mercator_lat,
};

use super::{GisLayerConfig, GisMapFilter, PendingGisTerrain};
use crate::{
    asset_hub::BinaryAssetHub,
    node_props::{prop_bool, prop_f32_opt as prop_f32, prop_str},
    postfx::quality::{enu_offset_vec3, resolve_world_origin_llh},
    registry::NodeWorldBounds,
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
};

const WGS84_RADIUS_M: f64 = 6_378_137.0;
const FALLBACK_TILE_PX: u32 = 256;
const MAX_GRADED_CACHE_ENTRIES: usize = 24;

/// Tile coordinate `(z, x, y)` in a GIS pyramid.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TileCoord {
    /// Zoom level (`0..=24`).
    pub z: u8,
    /// Column index (`0..total_x`).
    pub x: u32,
    /// Row index (`0..total_y`).
    pub y: u32,
}

/// Geographic and projected bounds of one imagery tile.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageryTileBounds {
    /// West longitude in degrees.
    pub west_deg: f64,
    /// South latitude in degrees.
    pub south_deg: f64,
    /// East longitude in degrees.
    pub east_deg: f64,
    /// North latitude in degrees.
    pub north_deg: f64,
    /// West coordinate in the tile's projected SRS (e.g. `EPSG:3857` meters).
    pub west_projected: f64,
    /// South coordinate in the tile's projected SRS.
    pub south_projected: f64,
    /// East coordinate in the tile's projected SRS.
    pub east_projected: f64,
    /// North coordinate in the tile's projected SRS.
    pub north_projected: f64,
}

/// Parameters required to expand all 17 Cesium imagery URL placeholders.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TileUrlParams {
    /// Tile `(z, x, y)` address.
    pub coord: TileCoord,
    /// Maximum LOD configured for this layer (used by `{reverseZ}`).
    pub max_lod: u8,
    /// Number of tiles along X at zoom level 0 (`level0_tiles_x`).
    pub level0_tiles_x: u8,
    /// Number of tiles along Y at zoom level 0 (`level0_tiles_y`).
    pub level0_tiles_y: u8,
    /// Geographic & projected bounds of this tile.
    pub bounds: ImageryTileBounds,
    /// Requested pixel width (`{width}`).
    pub width: u32,
    /// Requested pixel height (`{height}`).
    pub height: u32,
}

/// Stacked imagery visual modulation parameters (`F10.1`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageryColorAdjust {
    /// Alpha multiplier (`0.0..=1.0`).
    pub opacity: f32,
    /// Brightness multiplier (`1.0` neutral).
    pub brightness: f32,
    /// Contrast multiplier (`1.0` neutral).
    pub contrast: f32,
    /// Hue shift in degrees (`0.0` neutral).
    pub hue: f32,
    /// Saturation multiplier (`1.0` neutral).
    pub saturation: f32,
}

impl Default for ImageryColorAdjust {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            brightness: 1.0,
            contrast: 1.0,
            hue: 0.0,
            saturation: 1.0,
        }
    }
}

/// Full per-texel grading specification combining per-layer [`ImageryColorAdjust`],
/// `GIS层 -> 地图滤镜` ([`GisMapFilter`]), optional globe backdrop compositing (`opacity < 1`),
/// split comparison mode (`启用分割线`), and `内置测试影像` watermark overlay.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct GisImageryGradeSpec {
    /// Per-layer imagery color modulation (`opacity`, `brightness`, `contrast`, `hue`, `saturation`).
    pub color_adjust: ImageryColorAdjust,
    /// Active 8-field `GIS层 -> 地图滤镜` parameters.
    pub gis_filter: GisMapFilter,
    /// When `Some([r, g, b])`, alpha-composites the imagery over the filtered globe base color
    /// so draped terrain reveals `地球颜色` instead of becoming transparent into the sky.
    pub globe_composite: Option<[u8; 3]>,
    /// When `true` alongside a non-identity `gis_filter`, applies `gis_filter` to the right half
    /// of the tile (`x >= width/2`) and leaves the left half unfiltered for split comparison.
    pub split_enabled: bool,
    /// When `true`, overlays crisp amber diagonal test-imagery lines on mip0.
    pub is_test_imagery: bool,
}

impl GisImageryGradeSpec {
    /// Returns `true` when no per-texel pixel modification is required.
    #[must_use]
    pub fn is_identity(&self) -> bool {
        self.color_adjust.is_color_identity()
            && self.gis_filter.is_identity()
            && self.globe_composite.is_none()
            && !self.is_test_imagery
    }

    fn cache_signature(&self) -> String {
        let globe_tag = match self.globe_composite {
            Some([r, g, b]) => format!(
                "gc{r}_{g}_{b}_o{:.2}",
                self.color_adjust.opacity.clamp(0.0, 1.0)
            ),
            None => "gc0".to_owned(),
        };
        format!(
            "{}|{}|{globe_tag}|sp={}|t={}",
            self.color_adjust.cache_signature(),
            self.gis_filter.cache_signature(),
            u8::from(self.split_enabled && !self.gis_filter.is_identity()),
            u8::from(self.is_test_imagery),
        )
    }
}

/// Cached procedural fallback and color-graded tile textures keyed by preset/style signature.
///
/// Uses bounded FIFO eviction so continuous `地图滤镜` slider drags never leak GPU/CPU memory.
#[derive(Resource, Default)]
pub struct GisImageryTileCache {
    fallback_textures: HashMap<String, Handle<Image>>,
    cache_order: VecDeque<String>,
}

impl ImageryColorAdjust {
    /// Returns `true` when brightness, contrast, hue, and saturation are at neutral identity (`1, 1, 0, 1`).
    #[must_use]
    pub fn is_color_identity(&self) -> bool {
        (sanitize_f32(self.brightness, 0.0, 4.0, 1.0) - 1.0).abs() < 1e-3
            && (sanitize_f32(self.contrast, 0.0, 4.0, 1.0) - 1.0).abs() < 1e-3
            && sanitize_f32(self.hue, -360.0, 360.0, 0.0).abs() < 1e-2
            && (sanitize_f32(self.saturation, 0.0, 4.0, 1.0) - 1.0).abs() < 1e-3
    }

    fn cache_signature(&self) -> String {
        format!(
            "b={:.2}|c={:.2}|h={:.1}|s={:.2}",
            sanitize_f32(self.brightness, 0.0, 4.0, 1.0),
            sanitize_f32(self.contrast, 0.0, 4.0, 1.0),
            sanitize_f32(self.hue, -360.0, 360.0, 0.0),
            sanitize_f32(self.saturation, 0.0, 4.0, 1.0),
        )
    }
}

impl GisImageryTileCache {
    fn insert_bounded(&mut self, key: String, handle: Handle<Image>) {
        if !self.fallback_textures.contains_key(&key) {
            while self.cache_order.len() >= MAX_GRADED_CACHE_ENTRIES {
                if let Some(oldest) = self.cache_order.pop_front() {
                    self.fallback_textures.remove(&oldest);
                }
            }
            self.cache_order.push_back(key.clone());
        }
        self.fallback_textures.insert(key, handle);
    }

    /// Returns a cached procedural fallback tile texture or synthesizes a high-detail regional tile for `style_key`.
    pub fn get_or_build_fallback(
        &mut self,
        style_key: &str,
        is_test_imagery: bool,
        images: &mut Assets<Image>,
    ) -> Handle<Image> {
        self.get_or_build_graded_fallback(
            style_key,
            is_test_imagery,
            &ImageryColorAdjust::default(),
            images,
        )
    }

    /// Returns a cached high-detail `512x512` regional imagery texture with per-texel [`ImageryColorAdjust`].
    pub fn get_or_build_graded_fallback(
        &mut self,
        style_key: &str,
        is_test_imagery: bool,
        color_adjust: &ImageryColorAdjust,
        images: &mut Assets<Image>,
    ) -> Handle<Image> {
        let spec = GisImageryGradeSpec {
            color_adjust: *color_adjust,
            gis_filter: GisMapFilter::default(),
            globe_composite: None,
            split_enabled: false,
            is_test_imagery,
        };
        self.get_or_build_gis_fallback(style_key, &spec, images)
    }

    /// Returns a cached high-detail `512x512` regional imagery texture graded with [`GisImageryGradeSpec`].
    pub fn get_or_build_gis_fallback(
        &mut self,
        style_key: &str,
        spec: &GisImageryGradeSpec,
        images: &mut Assets<Image>,
    ) -> Handle<Image> {
        let key = format!("hd:{style_key}|{}", spec.cache_signature());
        if let Some(handle) = self.fallback_textures.get(&key)
            && images.get(handle).is_some()
        {
            return handle.clone();
        }
        let img = build_high_detail_regional_imagery_tile_with_spec(style_key, spec);
        let handle = images.add(img);
        self.insert_bounded(key, handle.clone());
        handle
    }

    /// Returns a per-texel color-graded variant of `source_handle` when `color_adjust` is non-identity.
    pub fn get_or_grade_real_tile(
        &mut self,
        source_key: &str,
        source_handle: &Handle<Image>,
        color_adjust: &ImageryColorAdjust,
        images: &mut Assets<Image>,
    ) -> Handle<Image> {
        let spec = GisImageryGradeSpec {
            color_adjust: *color_adjust,
            gis_filter: GisMapFilter::default(),
            globe_composite: None,
            split_enabled: false,
            is_test_imagery: false,
        };
        self.get_or_grade_gis_real_tile(source_key, source_handle, &spec, images)
    }

    /// Returns a per-texel graded variant of `source_handle` honoring [`GisImageryGradeSpec`].
    pub fn get_or_grade_gis_real_tile(
        &mut self,
        source_key: &str,
        source_handle: &Handle<Image>,
        spec: &GisImageryGradeSpec,
        images: &mut Assets<Image>,
    ) -> Handle<Image> {
        if spec.is_identity() {
            return source_handle.clone();
        }
        let key = format!("graded:{source_key}|{}", spec.cache_signature());
        if let Some(handle) = self.fallback_textures.get(&key)
            && images.get(handle).is_some()
        {
            return handle.clone();
        }
        let Some(src_img) = images.get(source_handle) else {
            return source_handle.clone();
        };
        let Some(graded) = apply_gis_grade_to_image(src_img, spec) else {
            return source_handle.clone();
        };
        let handle = images.add(graded);
        self.insert_bounded(key, handle.clone());
        handle
    }
}

/// Runtime component attached to spawned `GisImagery` entities for async image upgrades and terrain draping.
#[derive(Component, Debug, Clone)]
pub struct PendingImageryTile {
    /// Canvas slot index.
    pub slot: usize,
    /// Source node ID.
    pub node_id: String,
    /// Whether this imagery layer is enabled and visible in the scene document.
    pub layer_visible: bool,
    /// Ground span along local X (used for standalone imagery wireframe overlays).
    pub span_x: f32,
    /// Ground span along local Z (used for standalone imagery wireframe overlays).
    pub span_z: f32,
    /// Per-axis UV tile repeat (`[level0_x * uv_repeat, level0_y * uv_repeat]`), propagated onto draped `GisTerrain` materials.
    pub uv_repeat: [f32; 2],
    /// Optional binary image URL (`imageAddress` or concrete expanded tile URL) resolved via [`BinaryAssetHub`].
    pub image_key: Option<String>,
    /// Candidate concrete tile URLs (ordered highest focus zoom -> root `0/0/0`) checked against [`BinaryAssetHub`].
    pub tile_lookup_keys: Vec<String>,
    /// Target `StandardMaterial` handle whose `base_color_texture` upgrades when the image loads.
    pub material: Handle<StandardMaterial>,
    /// Color adjustment parameters applied per-texel and via opacity.
    pub color_adjust: ImageryColorAdjust,
    /// Last `GIS层 -> 地图滤镜` parameters baked into the currently bound texture.
    pub applied_filter: GisMapFilter,
    /// Last globe backdrop RGB composited into the texture when `opacity < 0.99` over draped terrain.
    pub applied_globe_composite: Option<[u8; 3]>,
    /// Last `GIS层 -> 启用分割线` state baked into the currently bound texture.
    pub applied_split: bool,
    /// True once a real external image from [`BinaryAssetHub`] has been bound for the current grade spec.
    pub bound_real_image: bool,
}

/// Live camera-driven dynamic slippy-tile focus state attached to `GisImagery` entities.
///
/// Tracks the active 3D camera's ground intersection and altitude zoom level (`2..=max_lod`),
/// promoting newly streamed higher-zoom tiles in place without respawning scene entities.
#[derive(Component, Debug, Clone)]
pub struct ImageryDynamicFocusState {
    provider: TwinGisImageryProvider,
    preset_id: Option<String>,
    image_address: Option<String>,
    wmts_layer: Option<String>,
    wmts_style: Option<String>,
    wmts_tile_matrix_set: Option<String>,
    asset_id: Option<String>,
    projection: TwinGisProjection,
    max_lod: u8,
    level0_x: u8,
    level0_y: u8,
    root_bounds: [f64; 4],
    origin_llh: [f64; 3],
    last_camera_tile: Option<TileCoord>,
    /// Key of the sharpest real tile currently bound to `PendingImageryTile::material`.
    pub bound_tile_key: Option<String>,
}

/// Converts Bevy ENU `(x_east_m, z_south_m)` back to WGS84 `[lon_deg, lat_deg]` relative to `origin_llh`.
#[must_use]
pub fn enu_to_lon_lat(enu_x: f32, enu_z: f32, origin_llh: [f64; 3]) -> [f64; 2] {
    if !enu_x.is_finite() || !enu_z.is_finite() || !origin_llh.iter().all(|v| v.is_finite()) {
        return [origin_llh[0], origin_llh[1]];
    }
    let d_east = f64::from(enu_x);
    let d_north = -f64::from(enu_z);
    let lat_deg = (origin_llh[1] + (d_north / WGS84_RADIUS_M).to_degrees())
        .clamp(-85.051_128_78, 85.051_128_78);
    let cos_lat = origin_llh[1]
        .clamp(-85.0, 85.0)
        .to_radians()
        .cos()
        .max(1e-4);
    let lon_deg =
        (origin_llh[0] + (d_east / (WGS84_RADIUS_M * cos_lat)).to_degrees()).clamp(-180.0, 180.0);
    [lon_deg, lat_deg]
}

/// Derives an imagery slippy-tile zoom level (`2..=max_lod.min(18)`) from camera ground distance in meters.
#[must_use]
pub fn camera_altitude_to_zoom(distance_m: f32, max_lod: u8) -> u8 {
    let cap = max_lod.min(18);
    if cap <= 2 {
        return cap;
    }
    let eff = if distance_m.is_finite() {
        distance_m.max(20.0)
    } else {
        10_000.0
    };
    let raw_z = (40_075_016.0_f32 / (eff * 2.2)).log2().round();
    (raw_z as i32).clamp(2, i32::from(cap)) as u8
}

/// Projects `(lon_deg, lat_deg)` into Web Mercator (`EPSG:3857`) meters with latitude clamped to `±85°`.
#[must_use]
pub fn web_mercator_project(lon_deg: f64, lat_deg: f64) -> [f64; 2] {
    let safe_lon = if lon_deg.is_finite() {
        lon_deg.clamp(-180.0, 180.0)
    } else {
        0.0
    };
    let safe_lat = clamp_web_mercator_lat(lat_deg);
    let x = WGS84_RADIUS_M * safe_lon.to_radians();
    let lat_rad = safe_lat.to_radians();
    let y = WGS84_RADIUS_M * (FRAC_PI_4 + 0.5 * lat_rad).tan().ln();
    [x, y]
}

/// Computes degree and projected bounds for a tile `(z, x, y)` inside `root_bounds = [w, s, e, n]`.
#[must_use]
pub fn compute_tile_bounds(
    coord: TileCoord,
    projection: TwinGisProjection,
    level0_tiles_x: u8,
    level0_tiles_y: u8,
    root_bounds: [f64; 4],
) -> ImageryTileBounds {
    let nx = u32::from(level0_tiles_x.max(1)).saturating_mul(1_u32 << coord.z.min(20));
    let ny = u32::from(level0_tiles_y.max(1)).saturating_mul(1_u32 << coord.z.min(20));
    let tx0 = (coord.x.min(nx.saturating_sub(1))) as f64 / nx.max(1) as f64;
    let tx1 = (coord.x.saturating_add(1).min(nx)) as f64 / nx.max(1) as f64;
    let ty0 = (coord.y.min(ny.saturating_sub(1))) as f64 / ny.max(1) as f64;
    let ty1 = (coord.y.saturating_add(1).min(ny)) as f64 / ny.max(1) as f64;

    let [rw, rs, re, rn] = root_bounds;
    let (clamped_s, clamped_n) = if projection == TwinGisProjection::WebMercator {
        (clamp_web_mercator_lat(rs), clamp_web_mercator_lat(rn))
    } else {
        (rs.clamp(-90.0, 90.0), rn.clamp(-90.0, 90.0))
    };

    let west_deg = rw + (re - rw) * tx0;
    let east_deg = rw + (re - rw) * tx1;
    // Tile row 0 is at the north edge (standard XYZ / WebMercator / WMTS convention).
    let north_deg = clamped_n - (clamped_n - clamped_s) * ty0;
    let south_deg = clamped_n - (clamped_n - clamped_s) * ty1;

    let (west_projected, south_projected, east_projected, north_projected) = match projection {
        TwinGisProjection::WebMercator => {
            let [wp, sp] = web_mercator_project(west_deg, south_deg);
            let [ep, np] = web_mercator_project(east_deg, north_deg);
            (wp, sp, ep, np)
        }
        TwinGisProjection::PlateCarree | TwinGisProjection::CustomLocal => {
            (west_deg, south_deg, east_deg, north_deg)
        }
    };

    ImageryTileBounds {
        west_deg,
        south_deg,
        east_deg,
        north_deg,
        west_projected,
        south_projected,
        east_projected,
        north_projected,
    }
}

/// Expands all 17 Cesium imagery URL placeholders (`{z}`, `{x}`, `{y}`, `{s}`, `{reverseX}`,
/// `{reverseY}`, `{reverseZ}`, `{westDegrees}`, `{southDegrees}`, `{eastDegrees}`, `{northDegrees}`,
/// `{westProjected}`, `{southProjected}`, `{eastProjected}`, `{northProjected}`, `{width}`, `{height}`).
#[must_use]
pub fn expand_imagery_url_template(template: &str, params: &TileUrlParams) -> String {
    let shift = params.coord.z.min(20);
    let total_x = u32::from(params.level0_tiles_x.max(1)).saturating_mul(1_u32 << shift);
    let total_y = u32::from(params.level0_tiles_y.max(1)).saturating_mul(1_u32 << shift);
    let reverse_x = total_x
        .saturating_sub(1)
        .saturating_sub(params.coord.x.min(total_x.saturating_sub(1)));
    let reverse_y = total_y
        .saturating_sub(1)
        .saturating_sub(params.coord.y.min(total_y.saturating_sub(1)));
    let reverse_z = params.max_lod.saturating_sub(params.coord.z);
    let lower_tpl = template.to_ascii_lowercase();
    let sub: String = if lower_tpl.contains("tianditu")
        || lower_tpl.contains("://t{s}.")
        || lower_tpl.contains("//t{s}.")
        || lower_tpl.contains("mt{s}.")
    {
        ((params.coord.x.wrapping_add(params.coord.y)) % 8).to_string()
    } else if lower_tpl.contains("0{s}.") || lower_tpl.contains("autonavi") {
        (((params.coord.x.wrapping_add(params.coord.y)) % 4) + 1).to_string()
    } else {
        let subdomains = ["a", "b", "c"];
        subdomains[(params.coord.x.wrapping_add(params.coord.y) as usize) % subdomains.len()]
            .to_owned()
    };

    let mut out = template.to_owned();
    let replacements: [(&str, String); 17] = [
        ("{z}", params.coord.z.to_string()),
        ("{x}", params.coord.x.to_string()),
        ("{y}", params.coord.y.to_string()),
        ("{s}", sub),
        ("{reverseX}", reverse_x.to_string()),
        ("{reverseY}", reverse_y.to_string()),
        ("{reverseZ}", reverse_z.to_string()),
        ("{westDegrees}", format!("{:.6}", params.bounds.west_deg)),
        ("{southDegrees}", format!("{:.6}", params.bounds.south_deg)),
        ("{eastDegrees}", format!("{:.6}", params.bounds.east_deg)),
        ("{northDegrees}", format!("{:.6}", params.bounds.north_deg)),
        (
            "{westProjected}",
            format!("{:.3}", params.bounds.west_projected),
        ),
        (
            "{southProjected}",
            format!("{:.3}", params.bounds.south_projected),
        ),
        (
            "{eastProjected}",
            format!("{:.3}", params.bounds.east_projected),
        ),
        (
            "{northProjected}",
            format!("{:.3}", params.bounds.north_projected),
        ),
        ("{width}", params.width.max(1).to_string()),
        ("{height}", params.height.max(1).to_string()),
    ];
    for (token, value) in replacements {
        if out.contains(token) {
            out = out.replace(token, &value);
        }
    }
    out
}

/// Configuration for building a concrete tile URL across all 6 [`TwinGisImageryProvider`] kinds.
#[derive(Debug, Clone)]
pub struct ImageryUrlSpec<'a> {
    /// Imagery service provider kind.
    pub provider: TwinGisImageryProvider,
    /// Optional preset identifier.
    pub preset_id: Option<&'a str>,
    /// User-supplied URL template or endpoint.
    pub url_template: Option<&'a str>,
    /// WMTS `LAYER` identifier.
    pub wmts_layer: Option<&'a str>,
    /// WMTS `STYLE` identifier.
    pub wmts_style: Option<&'a str>,
    /// WMTS `TILEMATRIXSET` identifier.
    pub wmts_tile_matrix_set: Option<&'a str>,
    /// Cesium Ion asset ID.
    pub asset_id: Option<&'a str>,
}

/// Builds and expands a provider-specific tile URL for `params`.
#[must_use]
pub fn build_provider_tile_url(spec: &ImageryUrlSpec<'_>, params: &TileUrlParams) -> String {
    let base = spec.url_template.map(str::trim).unwrap_or("");
    let raw_template = match spec.provider {
        TwinGisImageryProvider::UrlTemplate => base.to_owned(),
        TwinGisImageryProvider::Wmts => {
            if base.contains("{z}") || base.contains("{TileMatrix}") {
                base.replace("{TileMatrix}", "{z}")
                    .replace("{TileRow}", "{y}")
                    .replace("{TileCol}", "{x}")
            } else if !base.is_empty() {
                let sep = if base.contains('?') { '&' } else { '?' };
                let layer = spec.wmts_layer.unwrap_or("default");
                let style = spec.wmts_style.unwrap_or("default");
                let tms = spec.wmts_tile_matrix_set.unwrap_or("EPSG:3857");
                format!(
                    "{base}{sep}SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER={layer}&STYLE={style}&TILEMATRIXSET={tms}&FORMAT=image/png&TILEMATRIX={{z}}&TILEROW={{y}}&TILECOL={{x}}"
                )
            } else {
                String::new()
            }
        }
        TwinGisImageryProvider::ArcGis => {
            if base.contains("{z}") || base.contains("{westProjected}") {
                base.to_owned()
            } else if !base.is_empty() {
                let trimmed = base.trim_end_matches('/');
                format!("{trimmed}/tile/{{z}}/{{y}}/{{x}}")
            } else {
                String::new()
            }
        }
        TwinGisImageryProvider::SuperMap => {
            if base.contains("{z}") || base.contains("{x}") {
                base.to_owned()
            } else if !base.is_empty() {
                let trimmed = base.trim_end_matches('/');
                format!("{trimmed}/zxyTileImage.png?z={{z}}&x={{x}}&y={{y}}")
            } else {
                String::new()
            }
        }
        TwinGisImageryProvider::CesiumIon => {
            if !base.is_empty() {
                base.to_owned()
            } else {
                let aid = spec.asset_id.unwrap_or("1");
                format!("ion://assets/{aid}/{{z}}/{{x}}/{{y}}.png")
            }
        }
        TwinGisImageryProvider::Preset => {
            if !base.is_empty() {
                base.to_owned()
            } else {
                let pid = spec.preset_id.unwrap_or("satellite");
                format!("preset://{pid}/{{z}}/{{x}}/{{y}}.png")
            }
        }
    };
    expand_imagery_url_template(&raw_template, params)
}

fn sanitize_f32(v: f32, min: f32, max: f32, default: f32) -> f32 {
    if v.is_finite() {
        v.clamp(min, max)
    } else {
        default
    }
}

/// Modulates an sRGB color by [`ImageryColorAdjust`] (`brightness`, `contrast`, `hue`, `saturation`, `opacity`).
#[must_use]
pub fn apply_color_adjust(color: Color, adj: &ImageryColorAdjust) -> Color {
    let s = color.to_srgba();
    let sr = sanitize_f32(s.red, 0.0, 10.0, 0.0);
    let sg = sanitize_f32(s.green, 0.0, 10.0, 0.0);
    let sb = sanitize_f32(s.blue, 0.0, 10.0, 0.0);
    let sa = sanitize_f32(s.alpha, 0.0, 1.0, 1.0);

    let b = sanitize_f32(adj.brightness, 0.0, 4.0, 1.0);
    let c = sanitize_f32(adj.contrast, 0.0, 4.0, 1.0);
    let sat = sanitize_f32(adj.saturation, 0.0, 4.0, 1.0);
    let opacity = sanitize_f32(adj.opacity, 0.0, 1.0, 1.0);
    let alpha = sanitize_f32(sa * opacity, 0.0, 1.0, 1.0);

    let mut r = ((sr * b) - 0.5) * c + 0.5;
    let mut g = ((sg * b) - 0.5) * c + 0.5;
    let mut bl = ((sb * b) - 0.5) * c + 0.5;

    let lum = 0.299 * r + 0.587 * g + 0.114 * bl;
    r = lum + (r - lum) * sat;
    g = lum + (g - lum) * sat;
    bl = lum + (bl - lum) * sat;

    if adj.hue.is_finite() && adj.hue.abs() > 1e-3 {
        let angle = adj.hue.to_radians();
        let (sin_a, cos_a) = angle.sin_cos();
        let k: f32 = 1.0 / 3.0;
        let sqrt_k = k.sqrt();
        let m00 = cos_a + (1.0 - cos_a) * k;
        let m01 = k * (1.0 - cos_a) - sqrt_k * sin_a;
        let m02 = k * (1.0 - cos_a) + sqrt_k * sin_a;
        let nr = r * m00 + g * m01 + bl * m02;
        let ng = r * m02 + g * m00 + bl * m01;
        let nb = r * m01 + g * m02 + bl * m00;
        r = nr;
        g = ng;
        bl = nb;
    }

    Color::srgba(
        sanitize_f32(r, 0.0, 1.0, 0.0),
        sanitize_f32(g, 0.0, 1.0, 0.0),
        sanitize_f32(bl, 0.0, 1.0, 0.0),
        alpha,
    )
}

fn prop_vec2(node: &TwinSceneNode, keys: &[&str]) -> Option<[f32; 2]> {
    for (k, v) in &node.extra_props {
        if keys.iter().any(|cand| k == cand) {
            match v {
                TwinPropValue::Vec3(v3) if v3[0].is_finite() && v3[1].is_finite() => {
                    return Some([v3[0], v3[1]]);
                }
                TwinPropValue::FloatList(vals)
                    if vals.len() >= 2
                        && (vals[0] as f32).is_finite()
                        && (vals[1] as f32).is_finite() =>
                {
                    return Some([vals[0] as f32, vals[1] as f32]);
                }
                TwinPropValue::Str(s) => {
                    let parts: Vec<f32> = s
                        .split([',', ' '])
                        .filter_map(|p| p.trim().parse::<f32>().ok())
                        .filter(|x| x.is_finite())
                        .collect();
                    if parts.len() >= 2 {
                        return Some([parts[0], parts[1]]);
                    }
                }
                _ => {}
            }
        }
    }
    None
}

fn prop_vec3(node: &TwinSceneNode, keys: &[&str]) -> Option<[f32; 3]> {
    for (k, v) in &node.extra_props {
        if keys.iter().any(|cand| k == cand) {
            match v {
                TwinPropValue::Vec3(v3) if v3.iter().all(|x| x.is_finite()) => return Some(*v3),
                TwinPropValue::Str(s) => {
                    let parts: Vec<f32> = s
                        .split([',', ' '])
                        .filter_map(|p| p.trim().parse::<f32>().ok())
                        .filter(|x| x.is_finite())
                        .collect();
                    if parts.len() >= 3 {
                        return Some([parts[0], parts[1], parts[2]]);
                    }
                    if parts.len() == 2 {
                        return Some([parts[0], 0.0, parts[1]]);
                    }
                }
                _ => {}
            }
        }
    }
    None
}

/// Builds a crisp 256x256 procedural cartographic tile-grid `Image` for offline/preset imagery.
#[must_use]
pub fn build_procedural_imagery_tile(style_key: &str, is_test_imagery: bool) -> Image {
    let lower = style_key.to_ascii_lowercase();
    let (bg, grid_minor, grid_major, accent) =
        if lower.contains("dark") || lower.contains("night") || lower.contains("tech") {
            (
                [14_u8, 24, 42, 255],
                [26, 48, 78, 255],
                [46, 98, 148, 255],
                [56, 189, 248, 255],
            )
        } else if lower.contains("sat")
            || lower.contains("img")
            || lower.contains("aerial")
            || lower.contains("arcgis")
        {
            (
                [34_u8, 56, 46, 255],
                [44, 72, 58, 255],
                [68, 102, 82, 255],
                [120, 168, 134, 255],
            )
        } else {
            (
                [226_u8, 232, 240, 255],
                [198, 210, 224, 255],
                [148, 168, 192, 255],
                [96, 148, 212, 255],
            )
        };

    let size = FALLBACK_TILE_PX as usize;
    let mut data = vec![0_u8; size * size * 4];
    for y in 0..size {
        for x in 0..size {
            let off = (y * size + x) * 4;
            let mut px = bg;
            // Subtle land/water diagonal contour bands
            let band = ((x as i32 * 3 + y as i32 * 2) % 96).abs();
            if band < 18 {
                px = [
                    px[0].saturating_add(8),
                    px[1].saturating_add(10),
                    px[2].saturating_add(12),
                    255,
                ];
            }
            if x % 32 == 0 || y % 32 == 0 {
                px = grid_minor;
            }
            if x % 128 == 0 || y % 128 == 0 {
                px = grid_major;
            }
            if x < 2 || y < 2 || x >= size - 2 || y >= size - 2 {
                px = accent;
            }
            // Test imagery diagonal watermark band
            if is_test_imagery && ((x + y) % 64 < 6) {
                px = [217, 119, 6, 255];
            }
            data[off..off + 4].copy_from_slice(&px);
        }
    }

    Image::new(
        Extent3d {
            width: FALLBACK_TILE_PX,
            height: FALLBACK_TILE_PX,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}

fn hash2d_f32(ix: i32, iy: i32, seed: u32) -> f32 {
    let mut h = (ix as u32)
        .wrapping_mul(374_761_393)
        .wrapping_add((iy as u32).wrapping_mul(668_265_263))
        .wrapping_add(seed.wrapping_mul(2_246_822_519));
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    ((h ^ (h >> 16)) & 0xffff) as f32 / 65535.0
}

fn value_noise_2d(x: f32, y: f32, seed: u32) -> f32 {
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - ix as f32;
    let fy = y - iy as f32;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uy = fy * fy * (3.0 - 2.0 * fy);
    let a = hash2d_f32(ix, iy, seed);
    let b = hash2d_f32(ix + 1, iy, seed);
    let c = hash2d_f32(ix, iy + 1, seed);
    let d = hash2d_f32(ix + 1, iy + 1, seed);
    let ab = a + (b - a) * ux;
    let cd = c + (d - c) * ux;
    ab + (cd - ab) * uy
}

fn fbm_2d(mut x: f32, mut y: f32, seed: u32) -> f32 {
    let mut sum = 0.0_f32;
    let mut amp = 0.5_f32;
    for oct in 0..4_u32 {
        sum += value_noise_2d(x, y, seed.wrapping_add(oct * 97)) * amp;
        x *= 2.03;
        y *= 2.01;
        amp *= 0.5;
    }
    sum
}

#[inline]
fn grade_rgba_pixel(px: [u8; 4], spec: &GisImageryGradeSpec, apply_gis_filter: bool) -> [u8; 4] {
    let mut r = f32::from(px[0]) / 255.0;
    let mut g = f32::from(px[1]) / 255.0;
    let mut b = f32::from(px[2]) / 255.0;

    if !spec.color_adjust.is_color_identity() {
        let graded = apply_color_adjust(
            Color::srgba(r, g, b, 1.0),
            &ImageryColorAdjust {
                opacity: 1.0,
                ..spec.color_adjust
            },
        )
        .to_srgba();
        r = graded.red;
        g = graded.green;
        b = graded.blue;
    }

    if apply_gis_filter && !spec.gis_filter.is_identity() {
        (r, g, b) = spec.gis_filter.apply_srgb(r, g, b);
    }

    let out_a = if let Some([gr, gg, gb]) = spec.globe_composite {
        let op = sanitize_f32(spec.color_adjust.opacity, 0.0, 1.0, 1.0);
        let inv = 1.0 - op;
        r = r * op + (f32::from(gr) / 255.0) * inv;
        g = g * op + (f32::from(gg) / 255.0) * inv;
        b = b * op + (f32::from(gb) / 255.0) * inv;
        255
    } else {
        px[3]
    };

    [
        (r.clamp(0.0, 1.0) * 255.0).round() as u8,
        (g.clamp(0.0, 1.0) * 255.0).round() as u8,
        (b.clamp(0.0, 1.0) * 255.0).round() as u8,
        out_a,
    ]
}

/// Applies per-texel [`ImageryColorAdjust`] (`brightness`, `contrast`, `hue`, `saturation`) to a
/// 4-byte RGBA `Image` (including full mip chains generated by [`BinaryAssetHub`]).
#[must_use]
pub fn apply_color_adjust_to_image(src: &Image, adj: &ImageryColorAdjust) -> Option<Image> {
    apply_gis_grade_to_image(
        src,
        &GisImageryGradeSpec {
            color_adjust: *adj,
            gis_filter: GisMapFilter::default(),
            globe_composite: None,
            split_enabled: false,
            is_test_imagery: false,
        },
    )
}

/// Applies per-texel [`GisImageryGradeSpec`] (layer color adjustments, 7-channel `GIS层 -> 地图滤镜`,
/// split-comparison mask, globe backdrop alpha compositing, and test-imagery watermark) to an RGBA `Image`.
#[must_use]
pub fn apply_gis_grade_to_image(src: &Image, spec: &GisImageryGradeSpec) -> Option<Image> {
    let bytes = src.data.as_ref()?;
    let w = src.width() as usize;
    let h = src.height() as usize;
    let px_count = w.checked_mul(h)?;
    let mip0_bytes = px_count.checked_mul(4)?;
    let mip_levels = src.texture_descriptor.mip_level_count.max(1);
    if bytes.len() < mip0_bytes
        || !bytes.len().is_multiple_of(4)
        || (mip_levels == 1 && bytes.len() != mip0_bytes)
    {
        return None;
    }

    let mut out = Vec::with_capacity(bytes.len());
    let mut mip_w = w.max(1);
    let mut mip_h = h.max(1);
    let mut byte_cursor = 0usize;
    for level in 0..mip_levels {
        let level_px = mip_w.saturating_mul(mip_h);
        let level_bytes = level_px.saturating_mul(4);
        if byte_cursor + level_bytes > bytes.len() {
            break;
        }
        let slice = &bytes[byte_cursor..byte_cursor + level_bytes];
        let half_w = mip_w / 2;
        let test_shift = level.min(4);
        let test_step = (64_usize >> test_shift).max(8);
        let test_band = (5_usize >> test_shift).max(1);
        for (i, &[r, g, b, a]) in slice.as_chunks::<4>().0.iter().enumerate() {
            let x = i % mip_w;
            let y = i / mip_w;
            let mut src_px = [r, g, b, a];
            if spec.is_test_imagery && level <= 4 && ((x + y) % test_step < test_band) {
                src_px = [217, 119, 6, 255];
            }
            let apply_filter = !spec.split_enabled || x >= half_w;
            let graded = grade_rgba_pixel(src_px, spec, apply_filter);
            out.extend_from_slice(&graded);
        }
        byte_cursor += level_bytes;
        mip_w = (mip_w / 2).max(1);
        mip_h = (mip_h / 2).max(1);
    }
    if byte_cursor < bytes.len() {
        for &[r, g, b, a] in bytes[byte_cursor..].as_chunks::<4>().0 {
            let graded = grade_rgba_pixel([r, g, b, a], spec, true);
            out.extend_from_slice(&graded);
        }
    }

    let mut img = Image::new_uninit(
        src.texture_descriptor.size,
        src.texture_descriptor.dimension,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    );
    img.data = Some(out);
    img.data_order = src.data_order;
    img.texture_descriptor.mip_level_count = mip_levels;
    img.sampler = src.sampler.clone();
    Some(img)
}

/// Synthesizes a high-sharpness `512x512` regional cartographic/satellite imagery tile with
/// distinct geography for Hangzhou, Xi'an, Ninghai, Global/ArcGIS/Cesium, and Tech styles.
#[must_use]
pub fn build_high_detail_regional_imagery_tile(
    style_key: &str,
    is_test_imagery: bool,
    color_adjust: &ImageryColorAdjust,
) -> Image {
    build_high_detail_regional_imagery_tile_with_spec(
        style_key,
        &GisImageryGradeSpec {
            color_adjust: *color_adjust,
            gis_filter: GisMapFilter::default(),
            globe_composite: None,
            split_enabled: false,
            is_test_imagery,
        },
    )
}

/// Synthesizes a `512x512` regional imagery tile graded with full [`GisImageryGradeSpec`].
#[must_use]
pub fn build_high_detail_regional_imagery_tile_with_spec(
    style_key: &str,
    spec: &GisImageryGradeSpec,
) -> Image {
    let is_test_imagery = spec.is_test_imagery;
    let lower = style_key.to_ascii_lowercase();
    let is_tech = lower.contains("dark") || lower.contains("night") || lower.contains("tech");
    let is_hangzhou = lower.contains("hangzhou");
    let is_xian = lower.contains("xian");
    let is_ninghai = lower.contains("ninghai");
    let is_vector_map = lower.contains("wmts") || lower.contains("supermap");
    let seed: u32 = if is_hangzhou {
        0x485A_2026
    } else if is_xian {
        0x5841_2026
    } else if is_ninghai {
        0x4E48_2026
    } else {
        0x474C_2026
    };

    let size: usize = 512;
    let half_w = size / 2;
    let mut data = vec![0_u8; size * size * 4];
    for y in 0..size {
        let v = y as f32 / size as f32;
        for x in 0..size {
            let u = x as f32 / size as f32;
            let n = fbm_2d(u * 7.5, v * 7.5, seed);
            let detail = fbm_2d(u * 26.0, v * 26.0, seed ^ 0x9e37);

            let mut rgb: [f32; 3] = if is_tech {
                let grid_fine = ((x % 32 == 0) || (y % 32 == 0)) as u8 as f32;
                let grid_coarse = ((x % 128 == 0) || (y % 128 == 0)) as u8 as f32;
                let river =
                    (1.0 - ((v - (0.52 + 0.14 * (u * 5.2).sin())).abs() * 24.0).min(1.0)).powi(2);
                [
                    0.05 + 0.04 * n + 0.06 * grid_fine + 0.14 * grid_coarse + 0.05 * river,
                    0.09 + 0.07 * n + 0.14 * grid_fine + 0.32 * grid_coarse + 0.34 * river,
                    0.17 + 0.11 * n + 0.22 * grid_fine + 0.48 * grid_coarse + 0.52 * river,
                ]
            } else if is_vector_map {
                let road = (((u * 14.0).fract() - 0.5).abs() < 0.035
                    || ((v * 14.0).fract() - 0.5).abs() < 0.035) as u8
                    as f32;
                let park = (n > 0.58) as u8 as f32;
                [
                    0.88 - 0.10 * park + 0.09 * road - 0.04 * detail,
                    0.90 - 0.02 * park + 0.07 * road - 0.03 * detail,
                    0.93 - 0.12 * park + 0.02 * road - 0.03 * detail,
                ]
            } else {
                // Realistic satellite canopy + alluvial plains + rocky ridges
                let canopy = (0.45 + 0.55 * n) * (0.85 + 0.3 * detail);
                let mut col = [
                    0.15 + 0.22 * canopy + 0.10 * detail,
                    0.24 + 0.26 * canopy + 0.06 * detail,
                    0.16 + 0.15 * canopy + 0.05 * detail,
                ];
                if is_hangzhou {
                    // West Lake basin + Qiantang winding river + urban eastern plain
                    let lake_d = ((u - 0.34).powi(2) * 1.2 + (v - 0.52).powi(2)).sqrt();
                    let river_d = (v - (0.72 - 0.28 * u + 0.05 * (u * 8.0).sin())).abs();
                    if lake_d < 0.13 + 0.02 * n || river_d < 0.035 + 0.008 * n {
                        col = [
                            0.07 + 0.04 * detail,
                            0.22 + 0.06 * detail,
                            0.28 + 0.06 * detail,
                        ];
                    } else if u > 0.46 && v < 0.68 {
                        let block = (((u * 36.0).fract() < 0.12) || ((v * 36.0).fract() < 0.12))
                            as u8 as f32;
                        col = [
                            0.34 + 0.12 * detail + 0.12 * block,
                            0.36 + 0.11 * detail + 0.12 * block,
                            0.38 + 0.10 * detail + 0.11 * block,
                        ];
                    }
                } else if is_xian {
                    // Orthogonal Chang'an urban grid + Weihe northern river + Qinling southern mountains
                    let river_d = (v - (0.22 + 0.04 * (u * 6.5).cos())).abs();
                    if river_d < 0.026 {
                        col = [0.10, 0.25, 0.31];
                    } else if v > 0.72 {
                        col = [0.11 + 0.12 * n, 0.23 + 0.18 * n, 0.13 + 0.09 * n];
                    } else if (0.28..0.72).contains(&u) && (0.32..0.66).contains(&v) {
                        let grid = (((u * 40.0).fract() < 0.13) || ((v * 40.0).fract() < 0.13))
                            as u8 as f32;
                        col = [
                            0.42 + 0.10 * detail + 0.13 * grid,
                            0.40 + 0.09 * detail + 0.12 * grid,
                            0.37 + 0.08 * detail + 0.10 * grid,
                        ];
                    } else {
                        col = [0.36 + 0.14 * n, 0.38 + 0.14 * n, 0.27 + 0.09 * n];
                    }
                } else if is_ninghai {
                    // Eastern Xiangshan/Sanmen coastal bay + forested western ridges
                    let coast = 0.64 + 0.09 * (v * 5.4).sin() + 0.05 * n;
                    if u > coast {
                        let shallow = ((u - coast) * 8.0).clamp(0.0, 1.0);
                        col = [
                            0.10 * (1.0 - 0.5 * shallow),
                            0.30 - 0.11 * shallow,
                            0.38 - 0.06 * shallow,
                        ];
                    }
                }
                col
            };

            if is_test_imagery && ((x + y) % 64 < 6) {
                rgb = [0.85, 0.47, 0.02];
            }

            let raw_px = [
                (rgb[0].clamp(0.0, 1.0) * 255.0).round() as u8,
                (rgb[1].clamp(0.0, 1.0) * 255.0).round() as u8,
                (rgb[2].clamp(0.0, 1.0) * 255.0).round() as u8,
                255,
            ];
            let apply_filter = !spec.split_enabled || x >= half_w;
            let graded = grade_rgba_pixel(raw_px, spec, apply_filter);
            let off = (y * size + x) * 4;
            data[off..off + 4].copy_from_slice(&graded);
        }
    }

    Image::new(
        Extent3d {
            width: size as u32,
            height: size as u32,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}

/// Converts `(lon_deg, lat_deg)` into Web Mercator slippy-tile `(x, y)` coordinates at zoom `z`.
#[must_use]
pub fn lon_lat_to_slippy_tile(lon_deg: f64, lat_deg: f64, z: u8) -> TileCoord {
    let clamped_z = z.min(22);
    let n = (1_u64 << clamped_z) as f64;
    let lon = if lon_deg.is_finite() {
        lon_deg.clamp(-180.0, 180.0)
    } else {
        0.0
    };
    let lat = clamp_web_mercator_lat(lat_deg);
    let x_f = ((lon + 180.0) / 360.0 * n).floor();
    let lat_rad = lat.to_radians();
    let merc_y = (1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / std::f64::consts::PI) * 0.5;
    let y_f = (merc_y * n).floor();
    let max_idx = (1_u64 << clamped_z).saturating_sub(1) as f64;
    TileCoord {
        z: clamped_z,
        x: x_f.clamp(0.0, max_idx) as u32,
        y: y_f.clamp(0.0, max_idx) as u32,
    }
}

fn mercator_y_norm(lat_deg: f64) -> f64 {
    let clamped = clamp_web_mercator_lat(lat_deg);
    (FRAC_PI_4 + 0.5 * clamped.to_radians()).tan().ln()
}

/// Builds a subdivided ground mesh whose footprint and latitude V-coordinates reflect
/// `projection` (`WebMercator` non-linear `ln(tan(pi/4 + lat/2))` vs linear `PlateCarree`/`CustomLocal`).
#[must_use]
pub fn build_imagery_surface_mesh(
    width: f32,
    depth: f32,
    uv_repeat: f32,
    projection: TwinGisProjection,
    south_deg: f64,
    north_deg: f64,
) -> Mesh {
    build_imagery_surface_mesh_xy(
        width, depth, uv_repeat, uv_repeat, projection, south_deg, north_deg,
    )
}

/// Variant of [`build_imagery_surface_mesh`] with independent X/Y UV tile repeat (`level0TilesX` / `level0TilesY`).
#[must_use]
pub fn build_imagery_surface_mesh_xy(
    width: f32,
    depth: f32,
    uv_repeat_x: f32,
    uv_repeat_y: f32,
    projection: TwinGisProjection,
    south_deg: f64,
    north_deg: f64,
) -> Mesh {
    let hw = (width * 0.5).max(0.5);
    let hd = (depth * 0.5).max(0.5);
    let rx = uv_repeat_x.max(0.05);
    let ry = uv_repeat_y.max(0.05);
    let rows: usize = 16;

    let (merc_s, merc_n) = (mercator_y_norm(south_deg), mercator_y_norm(north_deg));
    let merc_span = (merc_n - merc_s).abs();
    let use_mercator_warp = projection == TwinGisProjection::WebMercator
        && merc_span > 1e-6
        && (north_deg - south_deg).abs() > 1e-4;

    let mut positions = Vec::with_capacity((rows + 1) * 2);
    let mut normals = Vec::with_capacity((rows + 1) * 2);
    let mut uvs = Vec::with_capacity((rows + 1) * 2);
    let mut indices = Vec::with_capacity(rows * 6);

    for i in 0..=rows {
        let row_t = (i as f64) / (rows as f64);
        let z = -hd + (2.0 * hd) * (row_t as f32);
        let v_norm = if use_mercator_warp {
            let lat = north_deg + (south_deg - north_deg) * row_t;
            let y_m = mercator_y_norm(lat);
            ((merc_n - y_m) / (merc_n - merc_s)).clamp(0.0, 1.0) as f32
        } else {
            row_t as f32
        };
        let v = v_norm * ry;
        positions.push([-hw, 0.0, z]);
        positions.push([hw, 0.0, z]);
        normals.push([0.0, 1.0, 0.0]);
        normals.push([0.0, 1.0, 0.0]);
        uvs.push([0.0, v]);
        uvs.push([rx, v]);
    }

    for i in 0..rows {
        let top_left = (i * 2) as u32;
        let top_right = top_left + 1;
        let bot_left = top_left + 2;
        let bot_right = top_left + 3;
        indices.extend_from_slice(&[
            top_left, bot_left, bot_right, top_left, bot_right, top_right,
        ]);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

struct TileLookupRequest<'a> {
    image_address: Option<&'a str>,
    provider: TwinGisImageryProvider,
    preset_id: Option<&'a str>,
    projection: TwinGisProjection,
    max_lod: u8,
    level0_x: u8,
    level0_y: u8,
    root_bounds: [f64; 4],
    focus_lon_lat: [f64; 2],
    node: &'a TwinSceneNode,
}

fn build_candidate_tile_lookup_keys(req: &TileLookupRequest<'_>) -> (Option<String>, Vec<String>) {
    let mut keys: Vec<String> = Vec::new();
    let mut push_unique = |cand: String| {
        let trimmed = cand.trim();
        if !trimmed.is_empty()
            && !trimmed.contains('{')
            && !keys.iter().any(|existing| existing == trimmed)
        {
            keys.push(trimmed.to_owned());
        }
    };

    let mut canonical_primary: Option<String> = None;
    if let Some(addr) = req.image_address {
        let trimmed = addr.trim();
        if !trimmed.is_empty() && !trimmed.contains('{') {
            canonical_primary = Some(trimmed.to_owned());
            push_unique(trimmed.to_owned());
        }
    }

    let spec = ImageryUrlSpec {
        provider: req.provider,
        preset_id: req.preset_id,
        url_template: req.image_address,
        wmts_layer: prop_str(req.node, &["wmtsLayer", "wmts-layer", "layer"]),
        wmts_style: prop_str(req.node, &["wmtsStyle", "wmts-style", "style"]),
        wmts_tile_matrix_set: prop_str(
            req.node,
            &["wmtsTileMatrixSet", "wmts-tile-matrix-set", "tileMatrixSet"],
        ),
        asset_id: prop_str(req.node, &["assetId", "asset-id"]),
    };

    if req.image_address.is_some() || !matches!(req.provider, TwinGisImageryProvider::UrlTemplate) {
        let z0_bounds = compute_tile_bounds(
            TileCoord { z: 0, x: 0, y: 0 },
            req.projection,
            req.level0_x,
            req.level0_y,
            req.root_bounds,
        );
        let z0_url = build_provider_tile_url(
            &spec,
            &TileUrlParams {
                coord: TileCoord { z: 0, x: 0, y: 0 },
                max_lod: req.max_lod,
                level0_tiles_x: req.level0_x,
                level0_tiles_y: req.level0_y,
                bounds: z0_bounds,
                width: FALLBACK_TILE_PX,
                height: FALLBACK_TILE_PX,
            },
        );
        if canonical_primary.is_none() && !z0_url.trim().is_empty() && !z0_url.contains('{') {
            canonical_primary = Some(z0_url.trim().to_owned());
        }

        let target_z = req.max_lod.min(12);
        let mut pyramid_coords: Vec<TileCoord> = Vec::with_capacity(8);
        for z in [target_z, 8, 4] {
            if z > 1 && z <= req.max_lod {
                let c = lon_lat_to_slippy_tile(req.focus_lon_lat[0], req.focus_lon_lat[1], z);
                if !pyramid_coords.contains(&c) {
                    pyramid_coords.push(c);
                }
            }
        }
        pyramid_coords.push(TileCoord { z: 1, x: 0, y: 0 });
        pyramid_coords.push(TileCoord { z: 0, x: 0, y: 0 });

        for coord in pyramid_coords {
            let bounds = compute_tile_bounds(
                coord,
                req.projection,
                req.level0_x,
                req.level0_y,
                req.root_bounds,
            );
            let params = TileUrlParams {
                coord,
                max_lod: req.max_lod,
                level0_tiles_x: req.level0_x,
                level0_tiles_y: req.level0_y,
                bounds,
                width: FALLBACK_TILE_PX,
                height: FALLBACK_TILE_PX,
            };
            let expanded = build_provider_tile_url(&spec, &params);
            push_unique(expanded);
        }
    }

    let primary = canonical_primary.or_else(|| keys.first().cloned());
    (primary, keys)
}

/// Spawns a `TwinNodeKind::GisImagery` ENU-anchored tile layer entity (`F10.1`, `P34`, `P35`, `E1`).
pub fn spawn_gis_imagery_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let (
        provider,
        preset_id,
        url_template,
        projection,
        max_lod,
        level0_x,
        level0_y,
        west_deg,
        south_deg,
        east_deg,
        north_deg,
        color_adjust,
        is_test_imagery,
    ) = match &ctx.node.payload {
        Some(TwinNodePayload::GisImagery {
            provider,
            preset_id,
            url_template,
            projection,
            max_lod,
            level0_tiles_x,
            level0_tiles_y,
            west_deg,
            south_deg,
            east_deg,
            north_deg,
            opacity,
            brightness,
            contrast,
            hue,
            saturation,
            is_test_imagery,
            ..
        }) => (
            *provider,
            preset_id.clone(),
            url_template.clone(),
            *projection,
            *max_lod,
            *level0_tiles_x,
            *level0_tiles_y,
            *west_deg,
            *south_deg,
            *east_deg,
            *north_deg,
            ImageryColorAdjust {
                opacity: (*opacity * ctx.node.opacity).clamp(0.0, 1.0),
                brightness: *brightness,
                contrast: *contrast,
                hue: *hue,
                saturation: *saturation,
            },
            *is_test_imagery,
        ),
        _ => (
            TwinGisImageryProvider::Preset,
            Some("satellite".to_owned()),
            None,
            TwinGisProjection::WebMercator,
            18,
            1,
            1,
            -180.0,
            -85.0,
            180.0,
            85.0,
            ImageryColorAdjust {
                opacity: ctx.node.opacity.clamp(0.0, 1.0),
                ..ImageryColorAdjust::default()
            },
            false,
        ),
    };

    let gis_cfg = GisLayerConfig::from_twin_doc(ctx.twin_doc);
    ctx.visual_registry.set_gis_layer_config(ctx.slot, gis_cfg);

    // P35 (`bottomImaLayer`) & P34 (`map`) option overrides; canonical `url_template` from
    // `NodeGisImageryPayload` takes precedence when non-empty so inspector URL edits are not
    // shadowed by a stale preset `imageAddress` extra prop.
    let enabled = prop_bool(ctx.node, &["enable", "enabled"], true);
    let image_address = url_template.filter(|s| !s.trim().is_empty()).or_else(|| {
        prop_str(
            ctx.node,
            &[
                "urlTemplate",
                "imageAddress",
                "image-address",
                "url",
                "baseMapUrl",
            ],
        )
        .map(str::to_owned)
    });
    let bottom_pos = prop_vec3(ctx.node, &["imagePosition", "image-position"]);
    let bottom_size = prop_vec2(ctx.node, &["imageSize", "image-size"]);
    let map_center = prop_vec2(ctx.node, &["map-center", "mapCenter"]);

    let origin = resolve_world_origin_llh(&ctx.twin_doc.scene_settings.world_origin);
    let clamped_s = if projection == TwinGisProjection::WebMercator {
        clamp_web_mercator_lat(south_deg)
    } else {
        south_deg.clamp(-90.0, 90.0)
    };
    let clamped_n = if projection == TwinGisProjection::WebMercator {
        clamp_web_mercator_lat(north_deg)
    } else {
        north_deg.clamp(-90.0, 90.0)
    };

    let (center_offset, span_x, span_z) = if let Some(sz) = bottom_size {
        let off = bottom_pos.map_or(Vec3::ZERO, Vec3::from_array);
        (off, sz[0].abs().max(1.0), sz[1].abs().max(1.0))
    } else if projection == TwinGisProjection::CustomLocal {
        (
            Vec3::ZERO,
            ctx.node.scale[0].abs().max(100.0),
            ctx.node.scale[2].abs().max(100.0),
        )
    } else {
        let lon_span = (east_deg - west_deg).abs();
        let lat_span = (clamped_n - clamped_s).abs();
        if lon_span > 1.0 || lat_span > 1.0 {
            // Global/regional layer anchored near scene world origin (or map-center).
            let off = map_center.map_or(Vec3::ZERO, |mc| {
                enu_offset_vec3(
                    f64::from(mc[0]),
                    f64::from(mc[1]),
                    0.0,
                    origin[0],
                    origin[1],
                    origin[2],
                )
            });
            let sx = (ctx.node.scale[0].abs() * 200.0).clamp(100.0, 40_000.0);
            let aspect = match projection {
                TwinGisProjection::WebMercator => {
                    let [wp, sp] = web_mercator_project(west_deg, clamped_s);
                    let [ep, np] = web_mercator_project(east_deg, clamped_n);
                    let proj_w = (ep - wp).abs().max(1.0);
                    let proj_h = (np - sp).abs().max(1.0);
                    (proj_h / proj_w).clamp(0.1, 4.0) as f32
                }
                TwinGisProjection::PlateCarree => {
                    let deg_w = lon_span.max(1e-4);
                    let deg_h = lat_span.max(1e-4);
                    (deg_h / deg_w).clamp(0.1, 4.0) as f32
                }
                TwinGisProjection::CustomLocal => 1.0,
            };
            let sz = (ctx.node.scale[2].abs() * 200.0 * aspect).clamp(50.0, 40_000.0);
            (off, sx, sz)
        } else {
            let sw = enu_offset_vec3(west_deg, clamped_s, 0.0, origin[0], origin[1], origin[2]);
            let ne = enu_offset_vec3(east_deg, clamped_n, 0.0, origin[0], origin[1], origin[2]);
            let center = (sw + ne) * 0.5;
            let sx = (ne.x - sw.x).abs().max(10.0);
            let sz = (ne.z - sw.z).abs().max(10.0);
            (center, sx, sz)
        }
    };

    let is_concrete_orthophoto = image_address.as_deref().is_some_and(|addr| {
        !addr.contains('{')
            && (addr.ends_with(".webp")
                || addr.ends_with(".png")
                || addr.ends_with(".jpg")
                || addr.ends_with(".jpeg"))
    });
    let l0x = f32::from(level0_x.max(1));
    let l0y = f32::from(level0_y.max(1));
    let base_repeat = prop_f32(ctx.node, &["uvRepeat", "uv-repeat"])
        .filter(|v| *v > 0.0)
        .unwrap_or_else(|| {
            if is_concrete_orthophoto {
                1.0
            } else {
                (f32::from(max_lod.min(6)) * 0.5).max(1.0)
            }
        });
    let uv_repeat_x = (base_repeat * l0x).clamp(0.05, 256.0);
    let uv_repeat_y = (base_repeat * l0y).clamp(0.05, 256.0);
    let mesh_handle = ctx.meshes.add(build_imagery_surface_mesh_xy(
        span_x,
        span_z,
        uv_repeat_x,
        uv_repeat_y,
        projection,
        clamped_s,
        clamped_n,
    ));

    let style_key = preset_id
        .as_deref()
        .or(image_address.as_deref())
        .unwrap_or(match provider {
            TwinGisImageryProvider::Preset => "satellite",
            TwinGisImageryProvider::Wmts => "wmts",
            TwinGisImageryProvider::ArcGis => "arcgis",
            TwinGisImageryProvider::SuperMap => "supermap",
            TwinGisImageryProvider::CesiumIon => "cesium-ion",
            TwinGisImageryProvider::UrlTemplate => "url-template",
        })
        .to_owned();

    let focus_lon_lat = if let Some(mc) = map_center {
        [f64::from(mc[0]), f64::from(mc[1])]
    } else if (east_deg - west_deg).abs() < 60.0 && (clamped_n - clamped_s).abs() < 60.0 {
        [(west_deg + east_deg) * 0.5, (clamped_s + clamped_n) * 0.5]
    } else {
        [origin[0], origin[1]]
    };
    let (primary_image_key, tile_lookup_keys) =
        build_candidate_tile_lookup_keys(&TileLookupRequest {
            image_address: image_address.as_deref(),
            provider,
            preset_id: preset_id.as_deref(),
            projection,
            max_lod,
            level0_x,
            level0_y,
            root_bounds: [west_deg, clamped_s, east_deg, clamped_n],
            focus_lon_lat,
            node: ctx.node,
        });
    let resolved_pair = ctx.binary_hub.and_then(|hub| {
        tile_lookup_keys
            .iter()
            .find_map(|key| hub.resolve_image(key, false).map(|img| (key.clone(), img)))
    });
    let initial_grade_spec = GisImageryGradeSpec {
        color_adjust,
        gis_filter: gis_cfg.filter,
        globe_composite: None,
        split_enabled: gis_cfg.split_enabled,
        is_test_imagery,
    };
    let resolved_tex = resolved_pair.as_ref().map(|(_, h)| h.clone());
    let initial_bound_key = resolved_pair
        .as_ref()
        .filter(|_| initial_grade_spec.is_identity())
        .map(|(k, _)| k.clone());
    let bound_real_image = initial_bound_key.is_some();
    let dyn_focus_state = ImageryDynamicFocusState {
        provider,
        preset_id,
        image_address,
        wmts_layer: prop_str(ctx.node, &["wmtsLayer", "wmts-layer", "layer"]).map(str::to_owned),
        wmts_style: prop_str(ctx.node, &["wmtsStyle", "wmts-style", "style"]).map(str::to_owned),
        wmts_tile_matrix_set: prop_str(
            ctx.node,
            &["wmtsTileMatrixSet", "wmts-tile-matrix-set", "tileMatrixSet"],
        )
        .map(str::to_owned),
        asset_id: prop_str(ctx.node, &["assetId", "asset-id"]).map(str::to_owned),
        projection,
        max_lod,
        level0_x,
        level0_y,
        root_bounds: [west_deg, clamped_s, east_deg, clamped_n],
        origin_llh: origin,
        last_camera_tile: None,
        bound_tile_key: initial_bound_key,
    };

    let base_color = Color::srgba(1.0, 1.0, 1.0, color_adjust.opacity.clamp(0.0, 1.0));
    let alpha_mode = if color_adjust.opacity < 0.99 {
        AlphaMode::Blend
    } else {
        AlphaMode::Opaque
    };
    let mut std_mat = StandardMaterial {
        base_color,
        base_color_texture: resolved_tex,
        perceptual_roughness: 0.92,
        metallic: 0.0,
        alpha_mode,
        double_sided: true,
        cull_mode: None,
        ..default()
    };
    if ctx.selected {
        std_mat.emissive = LinearRgba::rgb(0.04, 0.25, 0.55);
    } else if ctx.hovered {
        std_mat.emissive = LinearRgba::rgb(0.02, 0.14, 0.30);
    }
    let mat_handle = ctx.materials.add(std_mat);

    let mut local_tf = ctx.local_transform;
    local_tf.translation += center_offset;
    local_tf.scale = Vec3::ONE;

    let mut world_tf = ctx.world_transform;
    world_tf.translation += center_offset;

    let vis = if enabled && ctx.node.visible {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_handle),
        MeshMaterial3d(mat_handle.clone()),
        local_tf,
        vis,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        PendingImageryTile {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            layer_visible: enabled && ctx.node.visible,
            span_x,
            span_z,
            uv_repeat: [uv_repeat_x, uv_repeat_y],
            image_key: primary_image_key,
            tile_lookup_keys,
            material: mat_handle.clone(),
            color_adjust,
            applied_filter: if bound_real_image {
                gis_cfg.filter
            } else {
                GisMapFilter::default()
            },
            applied_globe_composite: None,
            applied_split: if bound_real_image {
                gis_cfg.split_enabled
            } else {
                false
            },
            bound_real_image,
        },
        ImageryStyleTag {
            style_key,
            is_test_imagery,
        },
        dyn_focus_state,
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    // E1: ground-elevation imagery planes must not cast self-shadow moire onto Y=0.
    if should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    }

    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat_handle);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        NodeWorldBounds {
            center: world_tf.translation.into(),
            size: [span_x.max(0.2), 0.2, span_z.max(0.2)],
        },
    );
    NodeSpawnOutcome::Handled
}

/// Tag carrying the procedural fallback style key for a spawned imagery entity.
#[derive(Component, Debug, Clone)]
pub struct ImageryStyleTag {
    /// Preset or URL key used to synthesize offline cartographic grid tiles.
    pub style_key: String,
    /// Marks built-in test imagery (`B7`).
    pub is_test_imagery: bool,
}

/// Updates `PendingImageryTile::tile_lookup_keys` dynamically as the 3D camera pans or zooms,
/// prepending higher-zoom slippy tile URLs (`z <= 18`) around the camera's ground focus point.
pub fn update_dynamic_imagery_camera_focus(
    cameras: Query<(&GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut imageries: Query<(
        &GlobalTransform,
        &mut PendingImageryTile,
        &mut ImageryDynamicFocusState,
    )>,
) {
    for (img_gt, mut pending, mut dyn_state) in &mut imageries {
        if !pending.layer_visible {
            continue;
        }
        let has_template = dyn_state
            .image_address
            .as_deref()
            .is_some_and(|a| a.contains('{'))
            || !matches!(dyn_state.provider, TwinGisImageryProvider::UrlTemplate);
        if !has_template {
            continue;
        }

        let mut matched_cam: Option<(&GlobalTransform, Vec3)> = None;
        for (cam_gt, cam_layers) in &cameras {
            if cam_layers.is_none_or(|rl| rl.intersects(&RenderLayers::layer(pending.slot))) {
                matched_cam = Some((cam_gt, cam_gt.translation()));
                break;
            }
        }
        let Some((cam_gt, cam_pos)) = matched_cam else {
            continue;
        };

        let plane_y = img_gt.translation().y;
        let fwd = *cam_gt.forward();
        let focus_enu = if fwd.y < -0.05 && cam_pos.y > plane_y {
            let t = ((plane_y - cam_pos.y) / fwd.y).clamp(0.0, 150_000.0);
            cam_pos + fwd * t
        } else {
            Vec3::new(cam_pos.x, plane_y, cam_pos.z)
        };
        let cam_dist = cam_pos
            .distance(focus_enu)
            .max((cam_pos.y - plane_y).abs())
            .max(20.0);
        let cam_z = camera_altitude_to_zoom(cam_dist, dyn_state.max_lod);
        let [focus_lon, focus_lat] = enu_to_lon_lat(focus_enu.x, focus_enu.z, dyn_state.origin_llh);
        if focus_lon < dyn_state.root_bounds[0] - 0.5
            || focus_lon > dyn_state.root_bounds[2] + 0.5
            || focus_lat < dyn_state.root_bounds[1] - 0.5
            || focus_lat > dyn_state.root_bounds[3] + 0.5
        {
            continue;
        }
        let cam_tile = lon_lat_to_slippy_tile(focus_lon, focus_lat, cam_z);
        if dyn_state.last_camera_tile == Some(cam_tile) {
            continue;
        }
        dyn_state.last_camera_tile = Some(cam_tile);

        let spec = ImageryUrlSpec {
            provider: dyn_state.provider,
            preset_id: dyn_state.preset_id.as_deref(),
            url_template: dyn_state.image_address.as_deref(),
            wmts_layer: dyn_state.wmts_layer.as_deref(),
            wmts_style: dyn_state.wmts_style.as_deref(),
            wmts_tile_matrix_set: dyn_state.wmts_tile_matrix_set.as_deref(),
            asset_id: dyn_state.asset_id.as_deref(),
        };

        let candidate_zooms = [
            cam_z,
            cam_z.saturating_sub(1),
            cam_z.saturating_sub(2),
            12.min(dyn_state.max_lod),
            8.min(dyn_state.max_lod),
            4.min(dyn_state.max_lod),
        ];
        let mut fresh_keys: Vec<String> = Vec::with_capacity(8);
        for z in candidate_zooms {
            if z < 2 || z > dyn_state.max_lod {
                continue;
            }
            let coord = lon_lat_to_slippy_tile(focus_lon, focus_lat, z);
            let bounds = compute_tile_bounds(
                coord,
                dyn_state.projection,
                dyn_state.level0_x,
                dyn_state.level0_y,
                dyn_state.root_bounds,
            );
            let expanded = build_provider_tile_url(
                &spec,
                &TileUrlParams {
                    coord,
                    max_lod: dyn_state.max_lod,
                    level0_tiles_x: dyn_state.level0_x,
                    level0_tiles_y: dyn_state.level0_y,
                    bounds,
                    width: FALLBACK_TILE_PX,
                    height: FALLBACK_TILE_PX,
                },
            );
            let trimmed = expanded.trim();
            if !trimmed.is_empty()
                && !trimmed.contains('{')
                && !fresh_keys.iter().any(|k| k == trimmed)
            {
                fresh_keys.push(trimmed.to_owned());
            }
        }

        if !fresh_keys.is_empty() {
            for existing in std::mem::take(&mut pending.tile_lookup_keys) {
                if fresh_keys.len() >= 24 {
                    break;
                }
                if !fresh_keys.contains(&existing) {
                    fresh_keys.push(existing);
                }
            }
            pending.tile_lookup_keys = fresh_keys;
        }
    }
}

fn ensure_sampler_address_modes(
    handle: &Handle<Image>,
    repeat_u: bool,
    repeat_v: bool,
    images: &mut Assets<Image>,
) {
    let want_u = if repeat_u {
        ImageAddressMode::Repeat
    } else {
        ImageAddressMode::ClampToEdge
    };
    let want_v = if repeat_v {
        ImageAddressMode::Repeat
    } else {
        ImageAddressMode::ClampToEdge
    };
    let already_matches = images.get(handle).is_some_and(|img| match &img.sampler {
        ImageSampler::Descriptor(d) => d.address_mode_u == want_u && d.address_mode_v == want_v,
        ImageSampler::Default => !repeat_u && !repeat_v,
    });
    if already_matches {
        return;
    }
    if let Some(mut img) = images.get_mut(handle) {
        let mut desc = match &img.sampler {
            ImageSampler::Descriptor(d) => d.clone(),
            ImageSampler::Default => ImageSamplerDescriptor {
                mag_filter: ImageFilterMode::Linear,
                min_filter: ImageFilterMode::Linear,
                mipmap_filter: ImageFilterMode::Linear,
                ..ImageSamplerDescriptor::default()
            },
        };
        desc.address_mode_u = want_u;
        desc.address_mode_v = want_v;
        img.sampler = ImageSampler::Descriptor(desc);
    }
}

/// Upgrades pending `GisImagery` materials with real [`BinaryAssetHub`] images (graded per-texel
/// with both per-layer color controls and live `GIS层 -> 地图滤镜`, progressively promoting higher-zoom
/// tiles as they arrive) or cached regional fallback tiles.
#[allow(clippy::too_many_lines)]
pub fn poll_pending_imagery_tiles(
    binary_hub: Option<Res<BinaryAssetHub>>,
    visual_registry: Option<Res<crate::registry::NodeVisualRegistry>>,
    mut cache: ResMut<GisImageryTileCache>,
    mut images: ResMut<Assets<Image>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    terrains: Query<&PendingGisTerrain>,
    mut query: Query<(
        &mut PendingImageryTile,
        &ImageryStyleTag,
        Option<&mut ImageryDynamicFocusState>,
    )>,
) {
    let mut active_terrain_slots = HashSet::new();
    for terrain in &terrains {
        if terrain.node_visible && terrain.default_material.is_some() {
            active_terrain_slots.insert(terrain.slot);
        }
    }
    // Aggregate desired per-axis sampler wrap modes per `AssetId<Image>` across all active
    // imagery layers so returning from `2x2` -> `1x1` cleanly restores `ClampToEdge` while
    // shared texture handles never ping-pong `AssetEvent::Modified` on idle frames.
    let mut desired_samplers: HashMap<bevy::asset::AssetId<Image>, (Handle<Image>, bool, bool)> =
        HashMap::new();
    let mut record_desired_sampler = |handle: &Handle<Image>, uv_repeat: [f32; 2]| {
        let want_u = uv_repeat[0] > 1.01;
        let want_v = uv_repeat[1] > 1.01;
        desired_samplers
            .entry(handle.id())
            .and_modify(|(_, ru, rv)| {
                *ru |= want_u;
                *rv |= want_v;
            })
            .or_insert_with(|| (handle.clone(), want_u, want_v));
    };

    for (mut pending, tag, mut dyn_focus) in &mut query {
        let gis_cfg = visual_registry
            .as_deref()
            .map_or_else(GisLayerConfig::default, |reg| {
                reg.gis_layer_config(pending.slot)
            });

        if let Some(reg) = visual_registry.as_deref()
            && let Some((rim, _)) = reg.resolve_live_highlight(pending.slot, &pending.node_id)
        {
            let target_emissive = if rim > 0.8 {
                LinearRgba::rgb(0.04, 0.25, 0.55)
            } else if rim > 0.2 {
                LinearRgba::rgb(0.02, 0.14, 0.30)
            } else {
                LinearRgba::BLACK
            };
            if materials
                .get(&pending.material)
                .is_some_and(|mat| mat.emissive != target_emissive)
                && let Some(mut mat) = materials.get_mut(&pending.material)
            {
                mat.emissive = target_emissive;
            }
        }

        let opacity = pending.color_adjust.opacity.clamp(0.0, 1.0);
        let globe_composite = (active_terrain_slots.contains(&pending.slot) && opacity < 0.99)
            .then(|| gis_cfg.effective_globe_rgb_u8());
        let grade_spec = GisImageryGradeSpec {
            color_adjust: pending.color_adjust,
            gis_filter: gis_cfg.filter,
            globe_composite,
            split_enabled: gis_cfg.split_enabled,
            is_test_imagery: tag.is_test_imagery,
        };
        let grade_dirty = pending.applied_filter != gis_cfg.filter
            || pending.applied_globe_composite != globe_composite
            || pending.applied_split != gis_cfg.split_enabled;

        let (target_base_color, target_alpha_mode) = if globe_composite.is_some() {
            (Color::WHITE, AlphaMode::Opaque)
        } else if opacity < 0.99 {
            (Color::srgba(1.0, 1.0, 1.0, opacity), AlphaMode::Blend)
        } else {
            (Color::WHITE, AlphaMode::Opaque)
        };
        if materials.get(&pending.material).is_some_and(|mat| {
            mat.base_color != target_base_color || mat.alpha_mode != target_alpha_mode
        }) && let Some(mut mat) = materials.get_mut(&pending.material)
        {
            mat.base_color = target_base_color;
            mat.alpha_mode = target_alpha_mode;
        }

        if pending.bound_real_image && dyn_focus.is_none() && !grade_dirty {
            if let Some(cur_tex) = materials
                .get(&pending.material)
                .and_then(|mat| mat.base_color_texture.as_ref())
            {
                record_desired_sampler(cur_tex, pending.uv_repeat);
            }
            continue;
        }
        if let Some(hub) = binary_hub.as_deref()
            && let Some((matched_key, real_img)) = pending
                .tile_lookup_keys
                .iter()
                .find_map(|key| hub.resolve_image(key, false).map(|img| (key.as_str(), img)))
                .or_else(|| {
                    pending
                        .image_key
                        .as_deref()
                        .and_then(|key| hub.resolve_image(key, false).map(|img| (key, img)))
                })
        {
            let already_same = dyn_focus
                .as_ref()
                .and_then(|d| d.bound_tile_key.as_deref())
                .is_some_and(|cur| cur == matched_key);
            if already_same && pending.bound_real_image && !grade_dirty {
                if let Some(cur_tex) = materials
                    .get(&pending.material)
                    .and_then(|mat| mat.base_color_texture.as_ref())
                {
                    record_desired_sampler(cur_tex, pending.uv_repeat);
                }
                continue;
            }
            let graded =
                cache.get_or_grade_gis_real_tile(matched_key, &real_img, &grade_spec, &mut images);
            record_desired_sampler(&graded, pending.uv_repeat);
            // If non-identity grading had to fall back to the ungraded handle (e.g. while a
            // previously GPU-only `ImageBitmap` tile is being re-uploaded with CPU RGBA pixels),
            // bind the ungraded tile as an immediate preview without locking `bound_real_image`
            // so the graded image replaces it as soon as CPU bytes arrive.
            let grading_complete = grade_spec.is_identity() || graded.id() != real_img.id();
            if let Some(cur) = materials.get(&pending.material) {
                let needs_tex_update = cur.base_color_texture.as_ref() != Some(&graded);
                if needs_tex_update && let Some(mut mat) = materials.get_mut(&pending.material) {
                    mat.base_color_texture = Some(graded);
                }
                if grading_complete {
                    let matched_owned = dyn_focus.is_some().then(|| matched_key.to_owned());
                    pending.bound_real_image = true;
                    pending.applied_filter = gis_cfg.filter;
                    pending.applied_globe_composite = globe_composite;
                    pending.applied_split = gis_cfg.split_enabled;
                    if let Some(d) = dyn_focus.as_mut() {
                        d.bound_tile_key = matched_owned;
                    }
                } else {
                    pending.bound_real_image = false;
                }
                continue;
            }
        }
        let needs_fallback = materials
            .get(&pending.material)
            .is_some_and(|mat| mat.base_color_texture.is_none() || grade_dirty);
        if needs_fallback && let Some(mut mat) = materials.get_mut(&pending.material) {
            let fallback =
                cache.get_or_build_gis_fallback(&tag.style_key, &grade_spec, &mut images);
            record_desired_sampler(&fallback, pending.uv_repeat);
            mat.base_color_texture = Some(fallback);
            pending.applied_filter = gis_cfg.filter;
            pending.applied_globe_composite = globe_composite;
            pending.applied_split = gis_cfg.split_enabled;
        } else if let Some(cur_tex) = materials
            .get(&pending.material)
            .and_then(|mat| mat.base_color_texture.as_ref())
        {
            record_desired_sampler(cur_tex, pending.uv_repeat);
        }
    }

    for (_, (handle, repeat_u, repeat_v)) in desired_samplers {
        ensure_sampler_address_modes(&handle, repeat_u, repeat_v, &mut images);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_all_17_cesium_url_placeholders() {
        let coord = TileCoord { z: 3, x: 2, y: 1 };
        let bounds = compute_tile_bounds(
            coord,
            TwinGisProjection::WebMercator,
            1,
            1,
            [-180.0, -89.9, 180.0, 89.9],
        );
        // Latitude must clamp to ±85.0° for WebMercator.
        assert!(bounds.north_deg <= 85.0 + 1e-9);
        assert!(bounds.south_deg >= -85.0 - 1e-9);

        let params = TileUrlParams {
            coord,
            max_lod: 18,
            level0_tiles_x: 1,
            level0_tiles_y: 1,
            bounds,
            width: 256,
            height: 256,
        };
        let tmpl = "https://{s}.tiles.example/{z}/{x}/{y}?rx={reverseX}&ry={reverseY}&rz={reverseZ}&bbox={westDegrees},{southDegrees},{eastDegrees},{northDegrees}&proj={westProjected},{southProjected},{eastProjected},{northProjected}&w={width}&h={height}";
        let url = expand_imagery_url_template(tmpl, &params);
        assert!(!url.contains('{'), "unexpanded placeholder in {url}");
        assert!(url.starts_with("https://a.tiles.example/3/2/1?"));
        assert!(url.contains("rx=5&ry=6&rz=15"));
        assert!(url.contains("&w=256&h=256"));
    }

    #[test]
    fn builds_urls_for_all_six_imagery_providers_and_adjusts_color() {
        let coord = TileCoord { z: 2, x: 1, y: 1 };
        let bounds = compute_tile_bounds(
            coord,
            TwinGisProjection::PlateCarree,
            2,
            1,
            [-180.0, -90.0, 180.0, 90.0],
        );
        let params = TileUrlParams {
            coord,
            max_lod: 10,
            level0_tiles_x: 2,
            level0_tiles_y: 1,
            bounds,
            width: 512,
            height: 512,
        };

        let wmts = build_provider_tile_url(
            &ImageryUrlSpec {
                provider: TwinGisImageryProvider::Wmts,
                preset_id: None,
                url_template: Some("https://gis.example/wmts"),
                wmts_layer: Some("img"),
                wmts_style: Some("default"),
                wmts_tile_matrix_set: Some("w"),
                asset_id: None,
            },
            &params,
        );
        assert!(wmts.contains("SERVICE=WMTS&REQUEST=GetTile"));
        assert!(wmts.contains("TILEMATRIX=2&TILEROW=1&TILECOL=1"));

        let arcgis = build_provider_tile_url(
            &ImageryUrlSpec {
                provider: TwinGisImageryProvider::ArcGis,
                preset_id: None,
                url_template: Some("https://gis.example/MapServer"),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
            },
            &params,
        );
        assert_eq!(arcgis, "https://gis.example/MapServer/tile/2/1/1");

        let supermap = build_provider_tile_url(
            &ImageryUrlSpec {
                provider: TwinGisImageryProvider::SuperMap,
                preset_id: None,
                url_template: Some("https://gis.example/iserver/map"),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
            },
            &params,
        );
        assert_eq!(
            supermap,
            "https://gis.example/iserver/map/zxyTileImage.png?z=2&x=1&y=1"
        );

        let modulated = apply_color_adjust(
            Color::srgba(0.8, 0.4, 0.2, 1.0),
            &ImageryColorAdjust {
                opacity: 0.5,
                brightness: 1.1,
                contrast: 1.0,
                hue: 90.0,
                saturation: 0.8,
            },
        )
        .to_srgba();
        assert!((modulated.alpha - 0.5).abs() < 1e-4);

        let fallback = build_procedural_imagery_tile("satellite", true);
        assert_eq!(fallback.texture_descriptor.size.width, FALLBACK_TILE_PX);
        assert_eq!(
            fallback.data.expect("rgba pixel data").len(),
            (FALLBACK_TILE_PX * FALLBACK_TILE_PX * 4) as usize
        );
    }

    #[test]
    fn handles_u32_max_tile_coords_and_nan_color_adjust_without_panic_or_nan() {
        let coord = TileCoord {
            z: 2,
            x: u32::MAX,
            y: u32::MAX,
        };
        let bounds = compute_tile_bounds(
            coord,
            TwinGisProjection::WebMercator,
            1,
            1,
            [-180.0, -85.0, 180.0, 85.0],
        );
        assert!(bounds.west_deg.is_finite() && bounds.east_deg.is_finite());
        assert!(bounds.south_deg.is_finite() && bounds.north_deg.is_finite());

        let params = TileUrlParams {
            coord,
            max_lod: 10,
            level0_tiles_x: 1,
            level0_tiles_y: 1,
            bounds,
            width: 256,
            height: 256,
        };
        let url = expand_imagery_url_template("https://{s}.tiles.example/{z}/{x}/{y}", &params);
        assert!(url.contains(&format!("/2/{}/{}", u32::MAX, u32::MAX)));

        let nan_adj = ImageryColorAdjust {
            opacity: f32::NAN,
            brightness: f32::NAN,
            contrast: f32::NAN,
            hue: f32::NAN,
            saturation: f32::NAN,
        };
        let out = apply_color_adjust(Color::srgba(0.6, 0.4, 0.2, 0.8), &nan_adj).to_srgba();
        assert!(
            out.red.is_finite()
                && out.green.is_finite()
                && out.blue.is_finite()
                && out.alpha.is_finite(),
            "expected finite color channels, got {out:?}"
        );
        assert!((out.alpha - 0.8).abs() < 1e-4);
    }

    #[test]
    fn differentiates_web_mercator_plate_carree_custom_local_and_resolves_expanded_tile_urls() {
        use crate::{
            env::SlotSurfaceModifiers, registry::NodeVisualRegistry, scene3d::NodeSpawnOutcome,
        };
        use bevy::{camera::visibility::RenderLayers, mesh::VertexAttributeValues};
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        let make_imagery_node = |id: &str, proj: TwinGisProjection, tmpl: &str| TwinSceneNode {
            id: id.into(),
            kind: TwinNodeKind::GisImagery,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::UrlTemplate,
                preset_id: None,
                url_template: Some(tmpl.to_owned()),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: proj,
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

        let doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();
        let tmpl = "http://127.0.0.1:57750/api/mock/gis/tiles/{z}/{x}/{y}.png";
        let concrete_z0 = "http://127.0.0.1:57750/api/mock/gis/tiles/0/0/0.png";

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<GisImageryTileCache>();

        let mut hub = BinaryAssetHub::default();
        let mut pending_bin = HashMap::new();
        let pending_rgba =
            HashMap::from([(concrete_z0.to_owned(), (2_u32, 2_u32, vec![255_u8; 16]))]);
        {
            let mut images = app.world_mut().resource_mut::<Assets<Image>>();
            hub.ingest_pending_assets(&mut pending_bin, &pending_rgba, None, &mut images);
        }
        app.insert_resource(hub);

        let n_merc = make_imagery_node("img-merc", TwinGisProjection::WebMercator, tmpl);
        let n_carree = make_imagery_node("img-carree", TwinGisProjection::PlateCarree, tmpl);
        let n_local = make_imagery_node("img-local", TwinGisProjection::CustomLocal, tmpl);

        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        world.resource_scope(|world, hub: Mut<BinaryAssetHub>| {
                            let mut cmds = world.commands();
                            for node in [&n_merc, &n_carree, &n_local] {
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
                                    binary_hub: Some(&hub),
                                    visual_registry: &mut reg,
                                    fx_diagnostics: None,
                                };
                                assert_eq!(
                                    spawn_gis_imagery_node(&mut ctx),
                                    NodeSpawnOutcome::Handled
                                );
                            }
                        });
                    });
                });
            });
            app.world_mut().flush();
        }

        let reg = app.world().resource::<NodeVisualRegistry>();
        let merc_bounds = reg.get(0, "img-merc").unwrap().world_bounds.unwrap();
        let carree_bounds = reg.get(0, "img-carree").unwrap().world_bounds.unwrap();
        let local_bounds = reg.get(0, "img-local").unwrap().world_bounds.unwrap();

        // WebMercator is ~square (sx ~ sz ~ 200), PlateCarree is ~2:1 equirectangular (sz ~ 94.4),
        // CustomLocal uses local 100x100 bounds.
        assert!((merc_bounds.size[0] - 200.0).abs() < 1e-2);
        assert!((merc_bounds.size[2] - merc_bounds.size[0]).abs() < 2.0);
        assert!((carree_bounds.size[0] - 200.0).abs() < 1e-2);
        assert!(carree_bounds.size[2] < 100.0 && carree_bounds.size[2] > 90.0);
        assert!((local_bounds.size[0] - 100.0).abs() < 1e-2);
        assert!((local_bounds.size[2] - 100.0).abs() < 1e-2);

        // Verify Mercator V-coordinates are warped non-linearly relative to PlateCarree linear V-coords.
        let merc_e = reg.get(0, "img-merc").unwrap().root_entity.unwrap();
        let carree_e = reg.get(0, "img-carree").unwrap().root_entity.unwrap();
        let meshes = app.world().resource::<Assets<Mesh>>();
        let merc_mesh = meshes
            .get(&app.world().entity(merc_e).get::<Mesh3d>().unwrap().0)
            .unwrap();
        let carree_mesh = meshes
            .get(&app.world().entity(carree_e).get::<Mesh3d>().unwrap().0)
            .unwrap();
        let Some(VertexAttributeValues::Float32x2(merc_uvs)) =
            merc_mesh.attribute(Mesh::ATTRIBUTE_UV_0)
        else {
            panic!("expected merc UV0");
        };
        let Some(VertexAttributeValues::Float32x2(carree_uvs)) =
            carree_mesh.attribute(Mesh::ATTRIBUTE_UV_0)
        else {
            panic!("expected carree UV0");
        };
        // Row 4 (25% from north): Mercator compresses mid/low-lat V relative to linear PlateCarree.
        assert!(
            (merc_uvs[8][1] - carree_uvs[8][1]).abs() > 0.25,
            "expected Mercator V warp ({}) to differ from linear PlateCarree V ({})",
            merc_uvs[8][1],
            carree_uvs[8][1]
        );

        // Concrete expanded tile URL (`0/0/0.png`) bound cleanly without literal `{z}/{x}/{y}`.
        let pending = app
            .world()
            .entity(merc_e)
            .get::<PendingImageryTile>()
            .unwrap();
        assert_eq!(pending.image_key.as_deref(), Some(concrete_z0));
        assert!(pending.bound_real_image);
        assert!(!pending.tile_lookup_keys.iter().any(|k| k.contains('{')));
    }

    #[test]
    fn prop_vec2_accepts_vec3_xy_and_float_list_without_equator_corruption() {
        use crate::{env::SlotSurfaceModifiers, registry::NodeVisualRegistry};
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let make_imagery_node = |id: &str, prop_val: TwinPropValue| {
            let mut extra_props = std::collections::BTreeMap::new();
            extra_props.insert("map-center".to_owned(), prop_val);
            TwinSceneNode {
                id: id.to_owned(),
                kind: TwinNodeKind::GisImagery,
                scale: [1.0, 1.0, 1.0],
                extra_props,
                payload: Some(TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::UrlTemplate,
                    preset_id: None,
                    url_template: Some("https://tile.example.com/{z}/{x}/{y}.png".to_owned()),
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 18,
                    level0_tiles_x: 1,
                    level0_tiles_y: 1,
                    west_deg: 118.0,
                    south_deg: 28.0,
                    east_deg: 122.0,
                    north_deg: 32.0,
                    opacity: 1.0,
                    brightness: 1.0,
                    contrast: 1.0,
                    hue: 0.0,
                    saturation: 1.0,
                    is_test_imagery: true,
                }),
                ..TwinSceneNode::default()
            }
        };

        let node_vec3 = make_imagery_node("gis-vec3", TwinPropValue::Vec3([120.15, 30.28, 0.0]));
        let node_list =
            make_imagery_node("gis-list", TwinPropValue::FloatList(vec![120.15, 30.28]));
        let doc = TwinSceneDocument {
            scene_settings: digitaltwin_scene::TwinSceneSettings {
                world_origin: digitaltwin_scene::TwinWorldOriginSettings {
                    lon: 120.15,
                    lat: 30.28,
                    alt: 0.0,
                    ..Default::default()
                },
                ..Default::default()
            },
            nodes: vec![node_vec3.clone(), node_list.clone()],
            ..TwinSceneDocument::default()
        };

        for node in [&node_vec3, &node_list] {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mat_map = HashMap::new();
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
                        spawn_gis_imagery_node(&mut ctx);
                    });
                });
            });
            app.world_mut().flush();
        }

        let reg = app.world().resource::<NodeVisualRegistry>();
        let b_vec3 = reg
            .get(0, "gis-vec3")
            .and_then(|r| r.world_bounds)
            .expect("vec3 bounds");
        let b_list = reg
            .get(0, "gis-list")
            .and_then(|r| r.world_bounds)
            .expect("list bounds");
        assert!(
            b_vec3.center[2].abs() < 100.0,
            "Vec3 [x,y,0] corrupted Z: {:?}",
            b_vec3.center
        );
        assert!((b_vec3.center[0] - b_list.center[0]).abs() < 1.0);
        assert!((b_vec3.center[2] - b_list.center[2]).abs() < 1.0);
    }

    #[test]
    fn arcgis_style_uses_satellite_palette_and_respects_explicit_uv_repeat() {
        let tile = build_procedural_imagery_tile("arcgis", false);
        let bytes = tile.data.as_ref().expect("tile pixel data");
        // Pixel (5, 5) sits inside the interior off the 32px grid lines and border frame.
        let off = (5 * 256 + 5) * 4;
        assert!(
            bytes[off + 1] > bytes[off] && bytes[off + 1] > bytes[off + 2] && bytes[off] < 80,
            "expected satellite green-earth palette for arcgis, got rgba={:?}",
            &bytes[off..off + 4]
        );

        let mut node = TwinSceneNode {
            id: "gis-imagery-arcgis".to_owned(),
            name: "ArcGIS影像".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::GisImagery,
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("uvRepeat".to_owned(), TwinPropValue::Float(1.0));
        assert_eq!(prop_f32(&node, &["uvRepeat", "uv-repeat"]), Some(1.0));
    }

    #[test]
    fn poll_pending_imagery_tiles_skips_get_mut_on_idle_frames() {
        use crate::registry::{NodeHighlightMeta, NodeVisualRegistry};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<Image>()
            .init_asset::<StandardMaterial>()
            .init_resource::<GisImageryTileCache>()
            .init_resource::<NodeVisualRegistry>();
        app.add_systems(Update, poll_pending_imagery_tiles);

        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let mat_id = mat_handle.id();

        let tile_entity = app
            .world_mut()
            .spawn((
                PendingImageryTile {
                    slot: 0,
                    node_id: "img-idle".to_owned(),
                    layer_visible: true,
                    span_x: 200.0,
                    span_z: 200.0,
                    uv_repeat: [1.0, 1.0],
                    image_key: None,
                    tile_lookup_keys: Vec::new(),
                    material: mat_handle,
                    color_adjust: ImageryColorAdjust::default(),
                    applied_filter: GisMapFilter::default(),
                    applied_globe_composite: None,
                    applied_split: false,
                    bound_real_image: false,
                },
                ImageryStyleTag {
                    style_key: "satellite".to_owned(),
                    is_test_imagery: false,
                },
            ))
            .id();

        {
            let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
            reg.register_root(0, "img-idle", tile_entity);
            reg.set_highlight_meta(
                0,
                "img-idle",
                NodeHighlightMeta {
                    runtime_allow_highlight: true,
                    ..NodeHighlightMeta::default()
                },
            );
            reg.set_slot_interaction(0, &[], None, false);
        }

        // Tick 1: binds graded fallback texture onto the empty material.
        app.update();
        assert!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(mat_id)
                .expect("imagery mat")
                .base_color_texture
                .is_some(),
            "fallback texture must be bound on first poll"
        );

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

        // Tick 2: idle frame with fallback bound and highlight == 0 -> zero Modified events.
        app.update();
        let idle_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id));
        assert!(
            !idle_modified,
            "idle imagery poll must not emit AssetEvent::Modified when emissive and fallback texture are unchanged"
        );

        // Tick 3: select imagery node -> emissive changes and emits Modified once.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &["img-idle".to_owned()], None, false);
        app.update();
        assert_ne!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(mat_id)
                .expect("highlighted mat")
                .emissive,
            LinearRgba::BLACK
        );
        let hl_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id));
        assert!(hl_modified, "selecting imagery node must update emissive");

        // Tick 4: steady highlighted idle frame -> zero Modified events.
        app.update();
        let steady_hl_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id));
        assert!(
            !steady_hl_modified,
            "steady highlighted imagery frame must not re-emit AssetEvent::Modified"
        );

        // Tick 5: clear selection -> emissive returns to BLACK and emits Modified once.
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(mat_id)
                .expect("unhighlighted mat")
                .emissive,
            LinearRgba::BLACK
        );
        let clear_modified = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id));
        assert!(clear_modified);

        // Tick 6: idle again -> zero Modified events.
        app.update();
        let post_clear_idle = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id));
        assert!(!post_clear_idle);
    }

    #[test]
    fn poll_pending_imagery_tiles_dynamic_focus_promotes_and_avoids_idle_churn() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<Image>()
            .init_asset::<StandardMaterial>()
            .init_resource::<GisImageryTileCache>();
        app.add_systems(Update, poll_pending_imagery_tiles);

        let key_z4 = "https://tiles.example/4/1/1.png";
        let key_z8 = "https://tiles.example/8/10/20.png";
        let mut hub = BinaryAssetHub::default();
        let mut pending_bin = HashMap::new();
        let pending_rgba = HashMap::from([
            (key_z4.to_owned(), (2_u32, 2_u32, vec![100_u8; 16])),
            (key_z8.to_owned(), (2_u32, 2_u32, vec![220_u8; 16])),
        ]);
        {
            let mut images = app.world_mut().resource_mut::<Assets<Image>>();
            hub.ingest_pending_assets(&mut pending_bin, &pending_rgba, None, &mut images);
        }
        let img_z4 = hub.resolve_image(key_z4, false).expect("z4 image in hub");
        let img_z8 = hub.resolve_image(key_z8, false).expect("z8 image in hub");
        app.insert_resource(hub);

        // Spawn with z4 pre-bound on material (e.g. spawn_gis_imagery_node), but bound_tile_key = None
        // to verify read-before-mut skips redundant AssetEvent::Modified when handle already matches.
        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color_texture: Some(img_z4.clone()),
                ..default()
            });
        let mat_id = mat_handle.id();

        let tile_entity = app
            .world_mut()
            .spawn((
                PendingImageryTile {
                    slot: 0,
                    node_id: "img-dyn".to_owned(),
                    layer_visible: true,
                    span_x: 200.0,
                    span_z: 200.0,
                    uv_repeat: [1.0, 1.0],
                    image_key: Some(key_z4.to_owned()),
                    tile_lookup_keys: vec![key_z4.to_owned()],
                    material: mat_handle,
                    color_adjust: ImageryColorAdjust::default(),
                    applied_filter: GisMapFilter::default(),
                    applied_globe_composite: None,
                    applied_split: false,
                    bound_real_image: false,
                },
                ImageryStyleTag {
                    style_key: "satellite".to_owned(),
                    is_test_imagery: false,
                },
                ImageryDynamicFocusState {
                    provider: TwinGisImageryProvider::UrlTemplate,
                    preset_id: None,
                    image_address: Some("https://tiles.example/{z}/{x}/{y}.png".to_owned()),
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 12,
                    level0_x: 1,
                    level0_y: 1,
                    root_bounds: [-180.0, -85.0, 180.0, 85.0],
                    origin_llh: [120.0, 30.0, 0.0],
                    last_camera_tile: None,
                    bound_tile_key: None,
                },
            ))
            .id();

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

        // Tick 1: z4 handle already bound on material -> updates bookkeeping with ZERO Modified events.
        app.update();
        assert!(
            !cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<StandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id)),
            "binding same Handle<Image> already present on material must not emit AssetEvent::Modified"
        );
        assert!(
            app.world()
                .entity(tile_entity)
                .get::<PendingImageryTile>()
                .expect("pending")
                .bound_real_image
        );
        assert_eq!(
            app.world()
                .entity(tile_entity)
                .get::<ImageryDynamicFocusState>()
                .expect("dyn focus")
                .bound_tile_key
                .as_deref(),
            Some(key_z4)
        );

        // Tick 2: idle dynamic-focus frame -> zero Modified events.
        app.update();
        assert!(
            !cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<StandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id))
        );

        // Camera zooms in -> prepend z8 tile key -> promotes once and emits Modified once.
        app.world_mut()
            .entity_mut(tile_entity)
            .get_mut::<PendingImageryTile>()
            .expect("pending")
            .tile_lookup_keys = vec![key_z8.to_owned(), key_z4.to_owned()];
        app.update();
        assert_eq!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(mat_id)
                .expect("mat")
                .base_color_texture
                .as_ref()
                .map(Handle::id),
            Some(img_z8.id())
        );
        assert_eq!(
            app.world()
                .entity(tile_entity)
                .get::<ImageryDynamicFocusState>()
                .expect("dyn focus")
                .bound_tile_key
                .as_deref(),
            Some(key_z8)
        );
        let promoted_count = cursor
            .read(
                app.world()
                    .resource::<Messages<AssetEvent<StandardMaterial>>>(),
            )
            .filter(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id))
            .count();
        assert_eq!(promoted_count, 1);

        // Tick 4: idle after z8 promotion -> zero Modified events.
        app.update();
        assert!(
            !cursor
                .read(
                    app.world()
                        .resource::<Messages<AssetEvent<StandardMaterial>>>()
                )
                .any(|ev| matches!(ev, AssetEvent::Modified { id } if *id == mat_id))
        );
    }

    #[test]
    fn static_imagery_tiles_use_render_world_only_without_retaining_cpu_copy() {
        let proc_tile = build_procedural_imagery_tile("satellite", false);
        assert_eq!(proc_tile.asset_usage, RenderAssetUsages::RENDER_WORLD);

        let regional = build_high_detail_regional_imagery_tile(
            "satellite",
            false,
            &ImageryColorAdjust::default(),
        );
        assert_eq!(regional.asset_usage, RenderAssetUsages::RENDER_WORLD);

        let src = Image::new_fill(
            Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            &[120, 140, 160, 255],
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
        );
        let graded = apply_color_adjust_to_image(
            &src,
            &ImageryColorAdjust {
                brightness: 1.25,
                ..ImageryColorAdjust::default()
            },
        )
        .expect("graded tile");
        assert_eq!(graded.asset_usage, RenderAssetUsages::RENDER_WORLD);
    }

    #[test]
    fn apply_color_adjust_grades_mipmapped_hub_tiles_and_poll_upgrades_from_external_bitmap() {
        let tile_url = "https://graded-mip.tiles.test/4/12/6.png".to_owned();
        let tmpl = "https://graded-mip.tiles.test/{z}/{x}/{y}.png".to_owned();
        let mut doc = digitaltwin_scene::TwinSceneDocument::default();
        doc.nodes.push(digitaltwin_scene::TwinSceneNode {
            id: "gis-mip".to_owned(),
            name: "GIS".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::GisImagery,
            payload: Some(digitaltwin_scene::TwinNodePayload::GisImagery {
                provider: digitaltwin_scene::TwinGisImageryProvider::UrlTemplate,
                preset_id: None,
                url_template: Some(tmpl),
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: digitaltwin_scene::TwinGisProjection::WebMercator,
                max_lod: 18,
                level0_tiles_x: 1,
                level0_tiles_y: 1,
                west_deg: -180.0,
                south_deg: -85.0,
                east_deg: 180.0,
                north_deg: 85.0,
                opacity: 1.0,
                brightness: 1.5,
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..digitaltwin_scene::TwinSceneNode::default()
        });

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<BinaryAssetHub>();
        app.init_resource::<GisImageryTileCache>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.add_systems(Update, poll_pending_imagery_tiles);

        // 1. Tile initially arrives GPU-only via `register_external_bitmap` (`data: None`).
        let ext_handle = {
            let world = app.world_mut();
            let mut images = world.remove_resource::<Assets<Image>>().expect("images");
            let mut hub = world.resource_mut::<BinaryAssetHub>();
            hub.sync_scene_texture_intents(0, &doc);
            let h = hub.upsert_external_gpu_image(&tile_url, 64, 64, &mut images);
            world.insert_resource(images);
            h
        };
        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial::default());
        let pending_entity = app
            .world_mut()
            .spawn((
                PendingImageryTile {
                    slot: 0,
                    node_id: "gis-mip".to_owned(),
                    layer_visible: true,
                    span_x: 200.0,
                    span_z: 200.0,
                    uv_repeat: [1.0, 1.0],
                    image_key: Some(tile_url.clone()),
                    tile_lookup_keys: vec![tile_url.clone()],
                    material: mat_handle.clone(),
                    color_adjust: ImageryColorAdjust {
                        brightness: 1.5,
                        ..ImageryColorAdjust::default()
                    },
                    applied_filter: GisMapFilter::default(),
                    applied_globe_composite: None,
                    applied_split: false,
                    bound_real_image: false,
                },
                ImageryStyleTag {
                    style_key: "satellite".to_owned(),
                    is_test_imagery: false,
                },
            ))
            .id();

        app.update();
        // Preview binds the external handle, but does NOT lock `bound_real_image` before grading succeeds.
        assert_eq!(
            app.world()
                .resource::<Assets<StandardMaterial>>()
                .get(&mat_handle)
                .and_then(|m| m.base_color_texture.as_ref())
                .map(Handle::id),
            Some(ext_handle.id())
        );
        assert!(
            !app.world()
                .entity(pending_entity)
                .get::<PendingImageryTile>()
                .expect("pending")
                .bound_real_image,
            "ungraded GPU-only preview must not lock bound_real_image when non-identity grading is active"
        );

        // 2. CPU RGBA upgrade arrives for the 64x64 power-of-two tile (BinaryAssetHub builds 7 mip levels).
        {
            let world = app.world_mut();
            let mut images = world.remove_resource::<Assets<Image>>().expect("images");
            let mut hub = world.resource_mut::<BinaryAssetHub>();
            hub.ingest_rgba_owned(
                tile_url.clone(),
                64,
                64,
                vec![100_u8; 64 * 64 * 4],
                &mut images,
            );
            let src_img = images.get(&ext_handle).expect("upgraded src image");
            assert!(
                src_img.texture_descriptor.mip_level_count > 1,
                "64x64 GIS tile in BinaryAssetHub must have mipmaps"
            );
            world.insert_resource(images);
        }

        app.update();
        let graded_handle = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&mat_handle)
            .and_then(|m| m.base_color_texture.as_ref())
            .cloned()
            .expect("graded texture bound");
        assert_ne!(
            graded_handle.id(),
            ext_handle.id(),
            "poll_pending_gis_imagery must swap to graded mipmapped tile once CPU pixels arrive"
        );
        let graded_img = app
            .world()
            .resource::<Assets<Image>>()
            .get(&graded_handle)
            .expect("graded image asset");
        assert_eq!(graded_img.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(graded_img.texture_descriptor.mip_level_count, 7);
        assert!(
            graded_img.data.as_deref().expect("graded pixels")[0] > 120,
            "brightness 1.5 must brighten mip0 pixels"
        );
        assert!(
            app.world()
                .entity(pending_entity)
                .get::<PendingImageryTile>()
                .expect("pending")
                .bound_real_image
        );
    }

    #[test]
    fn sampler_address_modes_handle_asymmetric_uv_reset_to_clamp_and_shared_handles_without_churn()
    {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<GisImageryTileCache>();
        app.init_resource::<Messages<AssetEvent<Image>>>();
        app.add_systems(Update, poll_pending_imagery_tiles);

        let tex = app
            .world_mut()
            .resource_mut::<Assets<Image>>()
            .add(Image::new(
                Extent3d {
                    width: 4,
                    height: 4,
                    depth_or_array_layers: 1,
                },
                TextureDimension::D2,
                vec![128_u8; 4 * 4 * 4],
                TextureFormat::Rgba8UnormSrgb,
                RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
            ));
        let mat_a = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color_texture: Some(tex.clone()),
                ..default()
            });
        let mat_b = app
            .world_mut()
            .resource_mut::<Assets<StandardMaterial>>()
            .add(StandardMaterial {
                base_color_texture: Some(tex.clone()),
                ..default()
            });

        let ent_a = app
            .world_mut()
            .spawn((
                PendingImageryTile {
                    slot: 0,
                    node_id: "img-a".to_owned(),
                    layer_visible: true,
                    span_x: 100.0,
                    span_z: 100.0,
                    uv_repeat: [2.0, 1.0],
                    image_key: None,
                    tile_lookup_keys: Vec::new(),
                    material: mat_a,
                    color_adjust: ImageryColorAdjust::default(),
                    applied_filter: GisMapFilter::default(),
                    applied_globe_composite: None,
                    applied_split: false,
                    bound_real_image: true,
                },
                ImageryStyleTag {
                    style_key: "arcgis".to_owned(),
                    is_test_imagery: false,
                },
            ))
            .id();

        // 1. Asymmetric 2x1 -> Repeat on U, ClampToEdge on V.
        app.update();
        let img = app
            .world()
            .resource::<Assets<Image>>()
            .get(&tex)
            .expect("img");
        assert!(
            matches!(
                &img.sampler,
                ImageSampler::Descriptor(d)
                    if d.address_mode_u == ImageAddressMode::Repeat
                        && d.address_mode_v == ImageAddressMode::ClampToEdge
            ),
            "2x1 repeat must set Repeat on U and ClampToEdge on V, got {:?}",
            img.sampler
        );

        // 2. Shared handle with a second 1x1 imagery must NOT ping-pong back and forth.
        let ent_b = app
            .world_mut()
            .spawn((
                PendingImageryTile {
                    slot: 1,
                    node_id: "img-b".to_owned(),
                    layer_visible: true,
                    span_x: 100.0,
                    span_z: 100.0,
                    uv_repeat: [1.0, 1.0],
                    image_key: None,
                    tile_lookup_keys: Vec::new(),
                    material: mat_b,
                    color_adjust: ImageryColorAdjust::default(),
                    applied_filter: GisMapFilter::default(),
                    applied_globe_composite: None,
                    applied_split: false,
                    bound_real_image: true,
                },
                ImageryStyleTag {
                    style_key: "arcgis".to_owned(),
                    is_test_imagery: false,
                },
            ))
            .id();
        app.update();
        app.world_mut()
            .resource_mut::<Messages<AssetEvent<Image>>>()
            .clear();
        app.update();
        let modified_count = app
            .world()
            .resource::<Messages<AssetEvent<Image>>>()
            .iter_current_update_messages()
            .filter(|ev| matches!(ev, AssetEvent::Modified { .. }))
            .count();
        assert_eq!(
            modified_count, 0,
            "shared texture handle must not emit idle AssetEvent::Modified ping-pong"
        );

        // 3. When ent_a also returns to 1x1, sampler cleanly resets to ClampToEdge on both axes.
        app.world_mut()
            .entity_mut(ent_a)
            .get_mut::<PendingImageryTile>()
            .expect("ent_a")
            .uv_repeat = [1.0, 1.0];
        let _ = ent_b;
        app.update();
        let img_reset = app
            .world()
            .resource::<Assets<Image>>()
            .get(&tex)
            .expect("img");
        assert!(
            matches!(
                &img_reset.sampler,
                ImageSampler::Descriptor(d)
                    if d.address_mode_u == ImageAddressMode::ClampToEdge
                        && d.address_mode_v == ImageAddressMode::ClampToEdge
            ),
            "returning all users to 1x1 must restore ClampToEdge on U and V, got {:?}",
            img_reset.sampler
        );
    }

    #[test]
    fn test_imagery_watermark_persists_across_mip_levels() {
        let mut src = Image::new_uninit(
            Extent3d {
                width: 64,
                height: 64,
                depth_or_array_layers: 1,
            },
            TextureDimension::D2,
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD,
        );
        // 64x64 + 32x32 + 16x16 mip chain filled with dark navy [10, 20, 40, 255]
        let total_px = 64 * 64 + 32 * 32 + 16 * 16;
        let mut data = Vec::with_capacity(total_px * 4);
        for _ in 0..total_px {
            data.extend_from_slice(&[10, 20, 40, 255]);
        }
        src.data = Some(data);
        src.texture_descriptor.mip_level_count = 3;

        let spec = GisImageryGradeSpec {
            is_test_imagery: true,
            ..GisImageryGradeSpec::default()
        };
        let graded = apply_gis_grade_to_image(&src, &spec).expect("graded");
        let bytes = graded.data.as_deref().expect("bytes");
        // Verify mip 0, mip 1 (offset 64*64*4), and mip 2 (offset (64*64+32*32)*4) all contain amber pixels.
        let has_amber = |slice: &[u8]| {
            slice
                .as_chunks::<4>()
                .0
                .iter()
                .any(|&[r, g, b, _]| r > 180 && g > 90 && b < 40)
        };
        let mip0_end = 64 * 64 * 4;
        let mip1_end = mip0_end + 32 * 32 * 4;
        assert!(
            has_amber(&bytes[..mip0_end]),
            "mip0 must contain amber test stripes"
        );
        assert!(
            has_amber(&bytes[mip0_end..mip1_end]),
            "mip1 must contain amber test stripes"
        );
        assert!(
            has_amber(&bytes[mip1_end..]),
            "mip2 must contain amber test stripes"
        );
    }
}
