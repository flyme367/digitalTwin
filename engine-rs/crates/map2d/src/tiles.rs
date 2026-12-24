//! Tile URL expansion for all 7 imagery protocols, LRU tile cache (≤ 256 per map),
//! and parent-tile fallback matching RustGIS tile pipeline design.

use std::{collections::VecDeque, fmt::Write as _};

use rustc_hash::{FxHashMap, FxHashSet};

use egui::{Rect, TextureId, pos2, vec2};
use serde::Serialize;

use crate::{
    config::{ImageryProtocol, MapTheme, WhaleMap2dConfig},
    proj::unproject_norm,
};

/// Hard cap on resident tile textures per map layer.
pub const MAX_TILES_PER_MAP: usize = 256;

/// Tile fetch request drained by the browser WASM host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TileRequest {
    /// Owning map layer ID.
    pub layer_id: String,
    /// Stable cache key (`map2d:{preset}:{z}/{x}/{y}` or hashed custom URL).
    pub key: String,
    /// Same-origin `/api/map2d/tile/...` or `/api/map2d/tile-proxy?url=...` fetch URL.
    pub url: String,
    /// Canonical theme preset slug.
    pub preset: String,
    /// Zoom level.
    pub z: u8,
    /// Tile column.
    pub x: u32,
    /// Tile row.
    pub y: u32,
}

/// Returns the safe maximum tile LOD supported by the active upstream imagery provider.
#[must_use]
pub const fn upstream_max_zoom(cfg: &WhaleMap2dConfig) -> u8 {
    match cfg.imagery_protocol {
        // ArcGIS `World_Dark_Gray_Base` fallback caps out at LOD 16.
        ImageryProtocol::Default if matches!(cfg.theme, MapTheme::DarkBlue) => 16,
        _ => 18,
    }
}

/// Returns whether the active protocol should request `@2x` (512px) raster tiles directly
/// at the given display DPR and `render_resolution`.
#[must_use]
pub fn prefers_2x_raster_tiles(cfg: &WhaleMap2dConfig, pixels_per_point: f32) -> bool {
    let ppp = if pixels_per_point.is_finite() && pixels_per_point > 0.0 {
        pixels_per_point
    } else {
        1.0
    };
    let res = if cfg.render_resolution.is_finite() && cfg.render_resolution > 0.0 {
        cfg.render_resolution.clamp(0.10, 4.0)
    } else {
        1.0
    };
    let supports_2x = matches!(cfg.imagery_protocol, ImageryProtocol::MapboxMvt)
        && !is_mapbox_vector_pbf_url(cfg)
        || (matches!(
            cfg.imagery_protocol,
            ImageryProtocol::UrlTemplate | ImageryProtocol::Arcgis | ImageryProtocol::Supermap
        ) && cfg.custom_service_url.contains("{r}"));
    supports_2x && (ppp * res) >= 1.5
}

/// Returns true when `MapboxMvt` is configured to fetch real `.pbf`/`.mvt` vector tiles rather
/// than Mapbox Styles raster PNGs (`DEF-MAP2D-07`).
#[must_use]
pub fn is_mapbox_vector_pbf_url(cfg: &WhaleMap2dConfig) -> bool {
    let raw = if !cfg.custom_service_url.trim().is_empty() {
        cfg.custom_service_url.trim()
    } else {
        cfg.mapbox_style_url.trim()
    };
    let lower = raw.to_ascii_lowercase();
    lower.contains(".pbf") || lower.contains(".mvt") || lower.starts_with("mapbox://v4/")
}

/// Writes the filter signature tag (`f0` or `f{gray}_{inv}_...`) into `out`, clearing it first.
pub fn write_filter_tag(out: &mut String, cfg: &WhaleMap2dConfig) {
    out.clear();
    if cfg.filter.enabled {
        let _ = write!(
            out,
            "f{:.0}_{:.0}_{:.0}_{:.0}_{:.0}_{:.0}_{:.0}",
            cfg.filter.grayscale,
            cfg.filter.invert,
            cfg.filter.sepia,
            cfg.filter.hue_rotate,
            cfg.filter.saturate,
            cfg.filter.brightness,
            cfg.filter.contrast
        );
    } else {
        out.push_str("f0");
    }
}

/// Reusable scratch buffers for zero-allocation per-tile cache key formatting across a frame.
#[derive(Debug, Default)]
pub struct TileKeyScratch {
    filter_tag: String,
    url: String,
    raw: String,
}

impl TileKeyScratch {
    /// Initializes reusable scratch buffers with `cfg`'s precomputed filter signature tag.
    #[must_use]
    pub fn new(cfg: &WhaleMap2dConfig) -> Self {
        let mut filter_tag = String::with_capacity(32);
        write_filter_tag(&mut filter_tag, cfg);
        Self {
            filter_tag,
            url: String::new(),
            raw: String::new(),
        }
    }

    /// Writes the canonical cache key for `(z, x, y)` into `out`, reusing internal scratch buffers.
    pub fn write_key(
        &mut self,
        out: &mut String,
        cfg: &WhaleMap2dConfig,
        z: u8,
        x: u32,
        y: u32,
        pixels_per_point: f32,
    ) {
        out.clear();
        match cfg.imagery_protocol {
            ImageryProtocol::Default => {
                let _ = write!(
                    out,
                    "map2d:{}:{}:{z}/{x}/{y}",
                    cfg.theme.api_slug(),
                    self.filter_tag
                );
            }
            _ => {
                write_expand_tile_url_hidpi(
                    &mut self.url,
                    &mut self.raw,
                    cfg,
                    z,
                    x,
                    y,
                    pixels_per_point,
                );
                let hash = fnv1a_64(self.url.as_bytes());
                let _ = write!(
                    out,
                    "map2d:ext:{}:{}:{hash:016x}",
                    cfg.theme.api_slug(),
                    self.filter_tag
                );
            }
        }
    }
}

/// Builds the canonical cache key for one tile coordinate + config signature (default DPR 1.0).
#[must_use]
pub fn tile_cache_key(cfg: &WhaleMap2dConfig, z: u8, x: u32, y: u32) -> String {
    tile_cache_key_hidpi(cfg, z, x, y, 1.0)
}

/// Builds the canonical cache key for one tile coordinate, incorporating `@2x` URL variants.
#[must_use]
pub fn tile_cache_key_hidpi(
    cfg: &WhaleMap2dConfig,
    z: u8,
    x: u32,
    y: u32,
    pixels_per_point: f32,
) -> String {
    let mut scratch = TileKeyScratch::new(cfg);
    let mut out = String::with_capacity(64);
    scratch.write_key(&mut out, cfg, z, x, y, pixels_per_point);
    out
}

/// Expands tile coordinates into a fetch URL supporting all 7 protocols (default DPR 1.0).
#[must_use]
pub fn expand_tile_url(cfg: &WhaleMap2dConfig, z: u8, x: u32, y: u32) -> String {
    expand_tile_url_hidpi(cfg, z, x, y, 1.0)
}

/// Writes the expanded fetch URL for `(z, x, y)` directly into `out`, reusing `raw_scratch`
/// for intermediate upstream URL construction before proxy encoding.
pub fn write_expand_tile_url_hidpi(
    out: &mut String,
    raw_scratch: &mut String,
    cfg: &WhaleMap2dConfig,
    z: u8,
    x: u32,
    y: u32,
    pixels_per_point: f32,
) {
    out.clear();
    let clamped_z = z.min(30);
    let dim = 1u32 << clamped_z;
    let rev_y = dim.saturating_sub(1).saturating_sub(y);
    let ppp = if pixels_per_point.is_finite() && pixels_per_point > 0.0 {
        pixels_per_point
    } else {
        1.0
    };
    let res = if cfg.render_resolution.is_finite() && cfg.render_resolution > 0.0 {
        cfg.render_resolution.clamp(0.10, 4.0)
    } else {
        1.0
    };
    let retina_suffix = if (ppp * res) >= 1.5 { "@2x" } else { "" };

    raw_scratch.clear();
    match cfg.imagery_protocol {
        ImageryProtocol::Default => {
            // ShanHaiBi `GIS地图（黑金）` grades real ArcGIS satellite terrain imagery
            // with warm golden-sepia relief rather than flat dark road tiles.
            let url_slug = if cfg.theme == MapTheme::BlackGold {
                "satellite"
            } else {
                cfg.theme.api_slug()
            };
            let _ = write!(out, "/api/map2d/tile/{url_slug}/{z}/{x}/{y}");
            return;
        }
        ImageryProtocol::TiandituWmts => {
            let layer = if cfg.tianditu_layer.is_empty() {
                "vec_w"
            } else {
                cfg.tianditu_layer.as_str()
            };
            let base = layer.strip_suffix("_w").unwrap_or(layer);
            let style = if cfg.wmts_style.is_empty() {
                "default"
            } else {
                cfg.wmts_style.as_str()
            };
            let matrix = if cfg.wmts_tile_matrix_set.is_empty() {
                "w"
            } else {
                cfg.wmts_tile_matrix_set.as_str()
            };
            let td_node = (x.wrapping_add(y)) % 8;
            let _ = write!(
                raw_scratch,
                "https://t{td_node}.tianditu.gov.cn/{layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER={base}&STYLE={style}&TILEMATRIXSET={matrix}&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk="
            );
            push_url_encoded(raw_scratch, cfg.tianditu_key.trim());
        }
        ImageryProtocol::MapboxMvt => {
            if is_mapbox_vector_pbf_url(cfg) {
                let raw_vec = if !cfg.custom_service_url.trim().is_empty() {
                    cfg.custom_service_url.trim()
                } else {
                    cfg.mapbox_style_url.trim()
                };
                let raw_token = cfg.mapbox_access_token.trim();
                if let Some(tileset_id) = raw_vec.strip_prefix("mapbox://v4/") {
                    let clean = tileset_id.trim_matches('/');
                    let _ = write!(
                        raw_scratch,
                        "https://api.mapbox.com/v4/{clean}/{z}/{x}/{y}.vector.pbf?access_token="
                    );
                    push_url_encoded(raw_scratch, raw_token);
                } else {
                    let mut i = 0;
                    while let Some(rel) = raw_vec[i..].find('{') {
                        raw_scratch.push_str(&raw_vec[i..i + rel]);
                        i += rel;
                        let rest = &raw_vec[i..];
                        if rest.starts_with("{z}") {
                            let _ = write!(raw_scratch, "{z}");
                            i += 3;
                        } else if rest.starts_with("{x}") {
                            let _ = write!(raw_scratch, "{x}");
                            i += 3;
                        } else if rest.starts_with("{y}") {
                            let _ = write!(raw_scratch, "{y}");
                            i += 3;
                        } else if rest.starts_with("{token}") {
                            push_url_encoded(raw_scratch, raw_token);
                            i += 7;
                        } else {
                            raw_scratch.push('{');
                            i += 1;
                        }
                    }
                    raw_scratch.push_str(&raw_vec[i..]);
                }
            } else {
                let raw_style = if cfg.mapbox_style_url.trim().is_empty() {
                    "mapbox://styles/mapbox/dark-v11"
                } else {
                    cfg.mapbox_style_url.trim()
                };
                let style_path = raw_style
                    .strip_prefix("mapbox://styles/")
                    .or_else(|| raw_style.strip_prefix("https://api.mapbox.com/styles/v1/"))
                    .unwrap_or(raw_style);
                let _ = write!(
                    raw_scratch,
                    "https://api.mapbox.com/styles/v1/{style_path}/tiles/256/{z}/{x}/{y}{retina_suffix}?access_token="
                );
                push_url_encoded(raw_scratch, cfg.mapbox_access_token.trim());
            }
        }
        ImageryProtocol::UrlTemplate | ImageryProtocol::Arcgis | ImageryProtocol::Supermap => {
            let tmpl = cfg.custom_service_url.trim();
            if tmpl.is_empty() {
                let _ = write!(out, "/api/map2d/tile/{}/{z}/{x}/{y}", cfg.theme.api_slug());
                return;
            }
            let sub = ["a", "b", "c"][((x.wrapping_add(y)) % 3) as usize];
            let raw_token = cfg.tianditu_key.trim();
            let mut i = 0;
            while let Some(rel) = tmpl[i..].find('{') {
                raw_scratch.push_str(&tmpl[i..i + rel]);
                i += rel;
                let rest = &tmpl[i..];
                if rest.starts_with("{s}") {
                    raw_scratch.push_str(sub);
                    i += 3;
                } else if rest.starts_with("{z}") {
                    let _ = write!(raw_scratch, "{z}");
                    i += 3;
                } else if rest.starts_with("{level}") {
                    let _ = write!(raw_scratch, "{z}");
                    i += 7;
                } else if rest.starts_with("{x}") {
                    let _ = write!(raw_scratch, "{x}");
                    i += 3;
                } else if rest.starts_with("{col}") {
                    let _ = write!(raw_scratch, "{x}");
                    i += 5;
                } else if rest.starts_with("{y}") {
                    let _ = write!(raw_scratch, "{y}");
                    i += 3;
                } else if rest.starts_with("{row}") {
                    let _ = write!(raw_scratch, "{y}");
                    i += 5;
                } else if rest.starts_with("{-y}") {
                    let _ = write!(raw_scratch, "{rev_y}");
                    i += 4;
                } else if rest.starts_with("{r}") {
                    raw_scratch.push_str(retina_suffix);
                    i += 3;
                } else if rest.starts_with("{token}") {
                    push_url_encoded(raw_scratch, raw_token);
                    i += 7;
                } else {
                    raw_scratch.push('{');
                    i += 1;
                }
            }
            raw_scratch.push_str(&tmpl[i..]);
        }
        ImageryProtocol::Wms => {
            let tmpl = cfg.custom_service_url.trim();
            if tmpl.is_empty() {
                let _ = write!(out, "/api/map2d/tile/{}/{z}/{x}/{y}", cfg.theme.api_slug());
                return;
            }
            let dim_f = f64::from(dim);
            let [w, n] = unproject_norm(
                f64::from(x) / dim_f,
                f64::from(y) / dim_f,
                crate::config::ProjectionMode::WebMercator,
            );
            let [e, s] = unproject_norm(
                (f64::from(x) + 1.0) / dim_f,
                (f64::from(y) + 1.0) / dim_f,
                crate::config::ProjectionMode::WebMercator,
            );
            let merc_half = 20_037_508.342_789_244;
            let span = (merc_half * 2.0) / dim_f;
            let mw = -merc_half + f64::from(x) * span;
            let me = mw + span;
            let mn = merc_half - f64::from(y) * span;
            let ms = mn - span;
            let mut i = 0;
            while let Some(rel) = tmpl[i..].find('{') {
                raw_scratch.push_str(&tmpl[i..i + rel]);
                i += rel;
                let rest = &tmpl[i..];
                if rest.starts_with("{bbox-epsg-3857}") {
                    let _ = write!(raw_scratch, "{mw:.2},{ms:.2},{me:.2},{mn:.2}");
                    i += 16;
                } else if rest.starts_with("{bbox-epsg-4326}") {
                    let _ = write!(raw_scratch, "{w:.6},{s:.6},{e:.6},{n:.6}");
                    i += 16;
                } else if rest.starts_with("{width}") {
                    raw_scratch.push_str("256");
                    i += 7;
                } else if rest.starts_with("{height}") {
                    raw_scratch.push_str("256");
                    i += 8;
                } else {
                    raw_scratch.push('{');
                    i += 1;
                }
            }
            raw_scratch.push_str(&tmpl[i..]);
        }
    }

    if raw_scratch.starts_with('/') {
        out.push_str(raw_scratch);
    } else {
        out.push_str("/api/map2d/tile-proxy?url=");
        push_url_encoded(out, raw_scratch);
    }
}

/// Expands tile coordinates into a fetch URL, preferring `@2x` raster tiles where supported
/// (e.g. Mapbox styles API and `{r}` custom templates) on HiDPI screens.
#[must_use]
pub fn expand_tile_url_hidpi(
    cfg: &WhaleMap2dConfig,
    z: u8,
    x: u32,
    y: u32,
    pixels_per_point: f32,
) -> String {
    let mut out = String::with_capacity(128);
    let mut raw_scratch = String::new();
    write_expand_tile_url_hidpi(&mut out, &mut raw_scratch, cfg, z, x, y, pixels_per_point);
    out
}

/// Parent-tile fallback UV sub-rect when a higher-zoom tile is still loading.
#[derive(Debug, Clone, Copy)]
pub struct FallbackTileSample {
    /// Cached parent texture key.
    pub tex_key: u64,
    /// UV sub-rect inside parent tile texture.
    pub uv: Rect,
}

/// Per-layer LRU tile tracker capped at [`MAX_TILES_PER_MAP`].
#[derive(Debug, Default)]
pub struct TileLruCache {
    /// Maps `(z, x, y)` to the texture key registered in `RenderContextData::textures`.
    entries: FxHashMap<(u8, u32, u32), String>,
    /// Access order queue (front = LRU, back = MRU).
    order: VecDeque<(u8, u32, u32)>,
    /// Cache keys already requested in flight.
    in_flight: FxHashSet<String>,
    /// Cache keys that failed recently (avoid infinite retry loops).
    failed: FxHashSet<String>,
    /// Theme signature this cache currently holds.
    signature: String,
    /// Evicted texture keys waiting for optional host cleanup.
    pub evicted_keys: Vec<String>,
}

impl TileLruCache {
    /// Resets the cache whenever theme, protocol, or filter parameters change.
    pub fn ensure_signature(&mut self, sig: &str) {
        if self.signature != sig {
            for key in self.entries.values() {
                self.evicted_keys.push(key.clone());
            }
            self.entries.clear();
            self.order.clear();
            self.in_flight.clear();
            self.failed.clear();
            self.signature = sig.to_owned();
        }
    }

    /// Touches and returns the registered texture key for `(z, x, y)` if present without allocating.
    pub fn get_key(&mut self, z: u8, x: u32, y: u32) -> Option<&str> {
        let coord = (z, x, y);
        if !self.entries.contains_key(&coord) {
            return None;
        }
        if self.order.back().copied() != Some(coord) {
            if let Some(pos) = self.order.iter().position(|c| *c == coord) {
                self.order.remove(pos);
            }
            self.order.push_back(coord);
        }
        self.entries.get(&coord).map(String::as_str)
    }

    /// Records a loaded tile key and evicts LRU entries above [`MAX_TILES_PER_MAP`].
    pub fn record_loaded(&mut self, z: u8, x: u32, y: u32, key: String) {
        self.in_flight.remove(&key);
        self.failed.remove(&key);
        let coord = (z, x, y);
        if let Some(pos) = self.order.iter().position(|c| *c == coord) {
            self.order.remove(pos);
        }
        self.entries.insert(coord, key);
        self.order.push_back(coord);
        while self.entries.len() > MAX_TILES_PER_MAP {
            if let Some(oldest) = self.order.pop_front()
                && let Some(evicted) = self.entries.remove(&oldest)
            {
                self.evicted_keys.push(evicted);
            }
        }
    }

    /// Marks a tile request key as failed so it is not re-requested endlessly.
    pub fn mark_failed(&mut self, key: &str) {
        self.in_flight.remove(key);
        if self.failed.len() >= 1024 {
            self.failed.clear();
        }
        self.failed.insert(key.to_owned());
    }

    /// Returns whether `key` is currently tracked as in-flight or loaded.
    #[must_use]
    pub fn tracks_in_flight(&self, key: &str) -> bool {
        self.in_flight.contains(key)
    }

    /// Queues a fetch request if the tile is neither cached, in-flight, nor failed.
    pub fn should_request(&mut self, key: &str) -> bool {
        if self.in_flight.contains(key) || self.failed.contains(key) {
            return false;
        }
        self.in_flight.insert(key.to_owned());
        true
    }

    /// Searches up to 10 ancestor zoom levels for an already-loaded texture & UV crop so large
    /// drill-down zoom jumps (e.g. `z=4 -> z=11` with intermediate LOD prefetch skipping) always
    /// keep a smooth upscaled ancestor backdrop until destination tiles finish loading.
    #[must_use]
    pub fn find_parent_texture(
        &self,
        z: u8,
        x: u32,
        y: u32,
        textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    ) -> Option<(TextureId, Rect)> {
        let mut pz = z;
        let mut px = x;
        let mut py = y;
        for step in 1..=10u32 {
            if pz == 0 {
                break;
            }
            pz -= 1;
            px >>= 1;
            py >>= 1;
            if let Some(key) = self.entries.get(&(pz, px, py))
                && let Some((tex_id, _)) = textures.get(key)
                && let Some(div) = 1u32.checked_shl(step)
            {
                let sub_x = x & (div - 1);
                let sub_y = y & (div - 1);
                let inv = 1.0 / div as f32;
                let uv = Rect::from_min_size(
                    pos2(sub_x as f32 * inv, sub_y as f32 * inv),
                    vec2(inv, inv),
                );
                return Some((*tex_id, uv));
            }
        }
        None
    }

    /// Returns number of resident tile entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns whether no tile entries are resident.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// Writes a short stable signature representing tile appearance and auth settings into `out`.
pub fn write_tile_signature(out: &mut String, cfg: &WhaleMap2dConfig) {
    out.clear();
    let url_hash = fnv1a_64(cfg.custom_service_url.as_bytes())
        ^ fnv1a_64(cfg.tianditu_layer.as_bytes()).rotate_left(7)
        ^ fnv1a_64(cfg.tianditu_key.as_bytes()).rotate_left(13)
        ^ fnv1a_64(cfg.wmts_style.as_bytes()).rotate_left(19)
        ^ fnv1a_64(cfg.wmts_tile_matrix_set.as_bytes()).rotate_left(23)
        ^ fnv1a_64(cfg.mapbox_style_url.as_bytes()).rotate_left(29)
        ^ fnv1a_64(cfg.mapbox_access_token.as_bytes()).rotate_left(37)
        ^ fnv1a_64(cfg.wfs_url.as_bytes()).rotate_left(43);
    let _ = write!(
        out,
        "{}:{:?}:{}:{url_hash:016x}:{:.0}:{:.0}:{:.0}:{:.0}:{:.0}:{:.0}:{:.0}",
        cfg.theme.api_slug(),
        cfg.imagery_protocol,
        u8::from(cfg.filter.enabled),
        cfg.filter.grayscale,
        cfg.filter.invert,
        cfg.filter.sepia,
        cfg.filter.hue_rotate,
        cfg.filter.saturate,
        cfg.filter.brightness,
        cfg.filter.contrast
    );
}

/// Computes a short stable signature representing tile appearance and auth settings.
#[must_use]
pub fn tile_signature(cfg: &WhaleMap2dConfig) -> String {
    let mut out = String::with_capacity(80);
    write_tile_signature(&mut out, cfg);
    out
}

/// Writes a plain `map2d:icon:{url}` texture cache key into `out`, reusing its capacity.
#[inline]
pub fn write_plain_icon_cache_key(out: &mut String, url: &str) {
    out.clear();
    out.reserve(11 + url.len());
    out.push_str("map2d:icon:");
    out.push_str(url);
}

/// Writes the texture cache key for a placed industry element into `out`, reusing its capacity.
pub fn write_element_icon_cache_key(out: &mut String, el: &crate::config::MapElementItem) {
    let url = el.icon_url.trim();
    let blend = el.blend_mode.trim();
    let blend_code = if blend.eq_ignore_ascii_case("multiply") {
        "m"
    } else if blend.eq_ignore_ascii_case("screen") {
        "s"
    } else if blend.eq_ignore_ascii_case("overlay") {
        "o"
    } else {
        "n"
    };
    let has_filter = el.filter_enabled
        && (el.grayscale.abs() > 0.5
            || el.invert.abs() > 0.5
            || el.sepia.abs() > 0.5
            || el.hue_rotate.abs() > 0.5
            || (el.saturate - 100.0).abs() > 0.5
            || (el.brightness - 100.0).abs() > 0.5
            || (el.contrast - 100.0).abs() > 0.5
            || el.blur_px > 0.4);
    if !has_filter && blend_code == "n" {
        write_plain_icon_cache_key(out, url);
        return;
    }
    let (gray, inv, sep, hue, sat, bri, con, blur) = if has_filter {
        (
            el.grayscale.clamp(0.0, 100.0).round() as i32,
            el.invert.clamp(0.0, 100.0).round() as i32,
            el.sepia.clamp(0.0, 100.0).round() as i32,
            el.hue_rotate.rem_euclid(360.0).round() as i32,
            el.saturate.clamp(0.0, 300.0).round() as i32,
            el.brightness.clamp(0.0, 300.0).round() as i32,
            el.contrast.clamp(0.0, 300.0).round() as i32,
            el.blur_px.clamp(0.0, 30.0).round() as i32,
        )
    } else {
        (0, 0, 0, 0, 100, 100, 100, 0)
    };
    out.clear();
    let _ = write!(
        out,
        "map2d:icon:ef{gray}_{inv}_{sep}_{hue}_{sat}_{bri}_{con}_{blur}_{blend_code}:{url}"
    );
}

/// Returns whether `cache_key` identifies an icon texture (`element`/`poi`) that must bypass
/// raster map theme grading and `地图滤镜` pixel filters.
#[must_use]
pub fn is_icon_texture_key(key: &str) -> bool {
    digitaltwin_map2d_gis_worker::is_icon_texture_key(key)
}

/// Builds the texture cache key for a placed industry element, encoding active `后处理`
/// filter/blur/blend parameters only when non-default so plain icons share one cached texture.
#[must_use]
pub fn element_icon_cache_key(el: &crate::config::MapElementItem) -> String {
    let mut out = String::with_capacity(64);
    write_element_icon_cache_key(&mut out, el);
    out
}

/// Extracts the underlying local fetch URL from either a plain (`map2d:icon:{url}`) or
/// post-processed (`map2d:icon:ef...:{url}`) icon texture cache key.
#[must_use]
pub fn extract_icon_url_from_key(cache_key: &str) -> Option<&str> {
    let rest = cache_key.strip_prefix("map2d:icon:")?;
    if let Some(after_ef) = rest.strip_prefix("ef") {
        let (_, url) = after_ef.split_once(':')?;
        Some(url)
    } else {
        Some(rest)
    }
}

/// Parses element `后处理` parameters `(filter, blur_px, blend_mode)` out of a post-processed icon
/// texture cache key built by [`element_icon_cache_key`].
#[must_use]
pub fn parse_icon_postfx_from_key(
    cache_key: &str,
) -> Option<(crate::config::MapFilter, f32, &'static str)> {
    let rest = cache_key.strip_prefix("map2d:icon:ef")?;
    let (tag, _) = rest.split_once(':')?;
    let mut parts = tag.split('_');
    let grayscale = parts.next()?.parse::<f32>().ok()?;
    let invert = parts.next()?.parse::<f32>().ok()?;
    let sepia = parts.next()?.parse::<f32>().ok()?;
    let hue_rotate = parts.next()?.parse::<f32>().ok()?;
    let saturate = parts.next()?.parse::<f32>().ok()?;
    let brightness = parts.next()?.parse::<f32>().ok()?;
    let contrast = parts.next()?.parse::<f32>().ok()?;
    let blur_px = parts.next()?.parse::<f32>().ok()?;
    let blend_mode = match parts.next()? {
        "m" => "multiply",
        "s" => "screen",
        "o" => "overlay",
        _ => "normal",
    };
    let filter_enabled = grayscale.abs() > 0.5
        || invert.abs() > 0.5
        || sepia.abs() > 0.5
        || hue_rotate.abs() > 0.5
        || (saturate - 100.0).abs() > 0.5
        || (brightness - 100.0).abs() > 0.5
        || (contrast - 100.0).abs() > 0.5;
    Some((
        crate::config::MapFilter {
            enabled: filter_enabled,
            grayscale,
            invert,
            sepia,
            hue_rotate,
            saturate,
            brightness,
            contrast,
        },
        blur_px.clamp(0.0, 30.0),
        blend_mode,
    ))
}

/// Parses `(theme, filter_tag, z, x, y)` back out of a default tile cache key.
#[must_use]
pub fn parse_theme_from_tile_key(key: &str) -> MapTheme {
    parse_theme_and_filter_from_tile_key(key).0
}

/// Parses `(theme, filter)` back out of a tile cache key produced by [`tile_cache_key`].
#[must_use]
pub fn parse_theme_and_filter_from_tile_key(key: &str) -> (MapTheme, crate::config::MapFilter) {
    let (raw_theme, raw_filter) =
        digitaltwin_map2d_gis_worker::parse_theme_and_filter_from_tile_key(key);
    let theme = match raw_theme {
        digitaltwin_map2d_gis_worker::TileThemeKind::Satellite => MapTheme::Satellite,
        digitaltwin_map2d_gis_worker::TileThemeKind::Basic => MapTheme::Basic,
        digitaltwin_map2d_gis_worker::TileThemeKind::BlackGold => MapTheme::BlackGold,
        digitaltwin_map2d_gis_worker::TileThemeKind::BlueBlack => MapTheme::BlueBlack,
        digitaltwin_map2d_gis_worker::TileThemeKind::GrassGreen => MapTheme::GrassGreen,
        digitaltwin_map2d_gis_worker::TileThemeKind::LightBlue => MapTheme::LightBlue,
        digitaltwin_map2d_gis_worker::TileThemeKind::DarkBlue => MapTheme::DarkBlue,
    };
    let filter = crate::config::MapFilter {
        enabled: raw_filter.enabled,
        grayscale: raw_filter.grayscale,
        invert: raw_filter.invert,
        sepia: raw_filter.sepia,
        hue_rotate: raw_filter.hue_rotate,
        saturate: raw_filter.saturate,
        brightness: raw_filter.brightness,
        contrast: raw_filter.contrast,
    };
    (theme, filter)
}

fn push_url_encoded(out: &mut String, input: &str) {
    out.reserve(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            let hi = b"0123456789ABCDEF"[(b >> 4) as usize] as char;
            let lo = b"0123456789ABCDEF"[(b & 0x0f) as usize] as char;
            out.push(hi);
            out.push(lo);
        }
    }
}

/// Percent-encodes a URL query value per RFC 3986 unreserved characters.
#[must_use]
pub fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    push_url_encoded(&mut out, input);
    out
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_mapbox_mvt_pbf_without_2x_and_preserves_styles_raster() {
        let pbf_cfg = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::MapboxMvt,
            mapbox_style_url: "mapbox://v4/mapbox.mapbox-streets-v8".to_owned(),
            mapbox_access_token: "tok".to_owned(),
            ..Default::default()
        };
        assert!(!prefers_2x_raster_tiles(&pbf_cfg, 2.0));
        let pbf_url = expand_tile_url_hidpi(&pbf_cfg, 4, 13, 6, 2.0);
        assert!(
            pbf_url.contains(".vector.pbf"),
            "expected pbf url, got {pbf_url}"
        );
        assert!(!pbf_url.contains("%402x") && !pbf_url.contains("@2x"));

        let custom_pbf = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::MapboxMvt,
            custom_service_url: "https://tiles.example.com/{z}/{x}/{y}.pbf".to_owned(),
            ..Default::default()
        };
        let custom_url = expand_tile_url_hidpi(&custom_pbf, 5, 10, 12, 2.0);
        assert!(custom_url.contains("5%2F10%2F12.pbf") || custom_url.contains("5/10/12.pbf"));

        let style_cfg = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::MapboxMvt,
            mapbox_style_url: "mapbox://styles/mapbox/dark-v11".to_owned(),
            ..Default::default()
        };
        assert!(prefers_2x_raster_tiles(&style_cfg, 2.0));
        let style_url = expand_tile_url_hidpi(&style_cfg, 5, 10, 12, 2.0);
        assert!(
            style_url.contains("tiles%2F256%2F5%2F10%2F12%402x")
                || style_url.contains("/tiles/256/5/10/12@2x")
        );
    }

    #[test]
    fn buffer_writers_reuse_capacity_and_handle_template_edge_cases() {
        let mut filter_buf = String::from("dirty-prefix");
        let mut key_buf = String::from("dirty-key");
        let mut url_buf = String::from("dirty-url");
        let mut raw_buf = String::from("dirty-raw");
        let mut sig_buf = String::from("dirty-sig");

        let default_cfg = WhaleMap2dConfig::default();
        write_filter_tag(&mut filter_buf, &default_cfg);
        assert_eq!(filter_buf, "f0");
        let mut key_scratch = TileKeyScratch::new(&default_cfg);
        key_scratch.write_key(&mut key_buf, &default_cfg, 4, 13, 6, 1.0);
        assert_eq!(key_buf, tile_cache_key(&default_cfg, 4, 13, 6));
        write_tile_signature(&mut sig_buf, &default_cfg);
        assert_eq!(sig_buf, tile_signature(&default_cfg));

        // Double-brace and unclosed-brace template edge cases
        let tmpl_cfg = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::UrlTemplate,
            custom_service_url: "/local/{{z}}/{x}/{y}{r}?lit={unknown}&tail={".to_owned(),
            ..Default::default()
        };
        write_expand_tile_url_hidpi(&mut url_buf, &mut raw_buf, &tmpl_cfg, 5, 10, 12, 2.0);
        assert_eq!(url_buf, "/local/{5}/10/12@2x?lit={unknown}&tail={");

        // Empty custom template falls back cleanly
        let empty_tmpl = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::UrlTemplate,
            custom_service_url: "   ".to_owned(),
            ..Default::default()
        };
        write_expand_tile_url_hidpi(&mut url_buf, &mut raw_buf, &empty_tmpl, 3, 1, 2, 1.0);
        assert_eq!(
            url_buf,
            format!("/api/map2d/tile/{}/3/1/2", empty_tmpl.theme.api_slug())
        );

        // Icon cache key buffer reuse across plain and filtered elements
        let mut icon_buf = String::with_capacity(96);
        let mut el = crate::config::MapElementItem {
            icon_url: " /kits/map2d/icons/tower.svg ".to_owned(),
            ..Default::default()
        };
        write_element_icon_cache_key(&mut icon_buf, &el);
        assert_eq!(icon_buf, "map2d:icon:/kits/map2d/icons/tower.svg");
        let ptr_before = icon_buf.as_ptr();
        let cap_before = icon_buf.capacity();

        el.filter_enabled = true;
        el.grayscale = 50.0;
        el.blend_mode = "Multiply".to_owned();
        write_element_icon_cache_key(&mut icon_buf, &el);
        assert_eq!(icon_buf, element_icon_cache_key(&el));
        assert_eq!(icon_buf.as_ptr(), ptr_before);
        assert_eq!(icon_buf.capacity(), cap_before);

        // Exotic templates: adjacent placeholders, UTF-8 query params, WMS z=0 / z=18 / z>=32 & u32::MAX overflow guards
        let adjacent_cfg = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::UrlTemplate,
            custom_service_url:
                "/瓦片/{s}{z}_{level}_{x}_{col}_{y}_{row}_{-y}{r}?名=孪生&tk={token}".to_owned(),
            tianditu_key: "密钥#1".to_owned(),
            ..Default::default()
        };
        write_expand_tile_url_hidpi(&mut url_buf, &mut raw_buf, &adjacent_cfg, 2, 1, 3, 2.0);
        assert_eq!(
            url_buf,
            "/瓦片/b2_2_1_1_3_3_0@2x?名=孪生&tk=%E5%AF%86%E9%92%A5%231"
        );

        let wms_cfg = WhaleMap2dConfig {
            imagery_protocol: ImageryProtocol::Wms,
            custom_service_url:
                "/wms?BBOX3857={bbox-epsg-3857}&BBOX4326={bbox-epsg-4326}&W={width}&H={height}"
                    .to_owned(),
            ..Default::default()
        };
        write_expand_tile_url_hidpi(&mut url_buf, &mut raw_buf, &wms_cfg, 0, 0, 0, 1.0);
        assert!(url_buf.contains("W=256&H=256"));
        let z18_max = (1u32 << 18) - 1;
        write_expand_tile_url_hidpi(
            &mut url_buf,
            &mut raw_buf,
            &wms_cfg,
            18,
            z18_max,
            z18_max,
            1.0,
        );
        assert!(url_buf.starts_with("/wms?BBOX3857="));
        // Must never panic on out-of-range z >= 32 or u32::MAX coordinates
        write_expand_tile_url_hidpi(
            &mut url_buf,
            &mut raw_buf,
            &wms_cfg,
            40,
            u32::MAX,
            u32::MAX,
            1.0,
        );
        assert!(!url_buf.is_empty());

        // TileLruCache::get_key borrows in-place without cloning
        let mut lru = TileLruCache::default();
        lru.record_loaded(5, 1, 2, String::from("map2d:dark:f0:5/1/2"));
        let p1 = lru.get_key(5, 1, 2).expect("hit 1").as_ptr();
        let p2 = lru.get_key(5, 1, 2).expect("hit 2").as_ptr();
        assert_eq!(p1, p2);
    }
}
