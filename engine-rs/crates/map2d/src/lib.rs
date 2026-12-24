//! Pure Rust/WASM 2D GIS tile & outline map rendering engine (`digitaltwin-map2d`) for ShanHaiBi.
//!
//! Zero JS map libraries: shared verbatim by the Editor canvas and the independent `/publish` runtime.

pub mod adcode;
pub mod basemap;
pub mod config;
pub mod geojson;
pub mod heatmap;
pub mod measure;
pub mod military;
pub mod mvt;
pub mod paint_gis;
pub mod paint_outline;
pub mod plotting;
pub mod proj;
pub mod theme;
pub mod tiles;
pub mod weather;
pub mod wind_field;

use rustc_hash::{FxHashMap, FxHashSet};

use digitaltwin_scene::LayerNode;
use egui::{Pos2, Rect, TextureId};
use serde::Serialize;

pub use config::{
    CameraViewPreset2d, ChoroplethRange, ClusterTier, HeatPoint, ImageryProtocol, MapElementItem,
    MapFilter, MapFlyline, MapMarker, MapPolyline, MapShape, MapTheme, MeasureConfig, MeasureMode,
    MilitaryPlotItem, MilitaryPlotKind, OutlineLegendConfig, OutlineMapConfig,
    OutlinePaddingConfig, OutlineRegionDatum, OutlineTooltipConfig, PathAnimationItem,
    ProjectionMode, RegionScope, ShapeLayerStyleConfig, TileMaskMode, VectorLabelStyleConfig,
    VectorLayerStyleConfig, WeatherHeatmapConfig, WeatherIsolineConfig, WeatherSample,
    WeatherWaveConfig, WhaleMap2dConfig,
};
pub use geojson::{GeoCollection, GeoFeature, GeoPolygon, build_inverted_mask_mesh};
pub use proj::{
    Camera2d, CameraTween, DEFAULT_FIT_PADDING_PX, DEFAULT_TWEEN_DURATION_MS, GeoBounds,
    format_area, format_distance, format_lon_lat, haversine_distance_m, spherical_polygon_area_m2,
};
pub use theme::{
    ThemePalette, apply_icon_postfx_rgba, apply_theme_and_filter_rgba, parse_css_color,
    strip_opaque_icon_backdrop_rgba,
};
pub use tiles::{MAX_TILES_PER_MAP, TileLruCache, TileRequest, expand_tile_url, tile_cache_key};

/// Event emitted by the 2D map runtime back to the host (`DTEV` `WidgetInteraction` envelope).
#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Map2dEvent {
    /// Administrative region clicked.
    RegionSelected {
        /// Map layer ID.
        layer_id: String,
        /// Optional 6-digit adcode.
        adcode: Option<String>,
        /// Display region name.
        name: String,
        /// Linked popup panel layer ID (from `面板设置`, if any).
        popup_layer_id: Option<String>,
    },
    /// Map drilled down or returned up one level.
    DrillChanged {
        /// Map layer ID.
        layer_id: String,
        /// Newly active adcode.
        adcode: String,
        /// Newly active region name.
        name: String,
        /// Drill stack depth (`0` = national / root).
        depth: usize,
    },
    /// Return button clicked.
    BackClicked {
        /// Map layer ID.
        layer_id: String,
        /// Restored adcode.
        adcode: String,
    },
    /// Marker pin clicked.
    MarkerClicked {
        /// Map layer ID.
        layer_id: String,
        /// Marker ID.
        marker_id: String,
        /// Marker display name.
        name: String,
        /// Linked popup layer ID (if any).
        popup_layer_id: Option<String>,
    },
    /// Industry element clicked (`元素层` / `默认元素 | v4.7.14`).
    ElementClicked {
        /// Map layer ID.
        layer_id: String,
        /// Element ID.
        element_id: String,
        /// Element display name.
        name: String,
        /// Linked popup layer ID (`面板设置`, if any).
        popup_layer_id: Option<String>,
    },
    /// Camera moved or zoomed by user interaction.
    CameraChanged {
        /// Map layer ID.
        layer_id: String,
        /// New center `[lon, lat]`.
        center: [f64; 2],
        /// New zoom level.
        zoom: f64,
    },
}

impl Map2dEvent {
    /// Returns the owning map layer identifier for this event.
    #[must_use]
    pub fn layer_id(&self) -> &str {
        match self {
            Self::RegionSelected { layer_id, .. }
            | Self::DrillChanged { layer_id, .. }
            | Self::BackClicked { layer_id, .. }
            | Self::MarkerClicked { layer_id, .. }
            | Self::ElementClicked { layer_id, .. }
            | Self::CameraChanged { layer_id, .. } => layer_id,
        }
    }

    /// Serializes this event to a JSON payload for the `DTEV` `WidgetInteraction` envelope.
    #[must_use]
    pub fn to_json(&self) -> Option<String> {
        serde_json::to_string(self).ok()
    }
}

/// Per-layer interactive state retained across frames.
#[derive(Debug, Default)]
pub struct Map2dLayerState {
    /// Current live camera (initialized from config on first frame).
    pub camera: Option<Camera2d>,
    /// Active smooth fly-to / drill-down camera tween.
    pub tween: Option<CameraTween>,
    /// Tile LRU tracker capped at `MAX_TILES_PER_MAP`.
    pub tiles: TileLruCache,
    /// Drill history stack `[(adcode, name, prev_camera)]`.
    pub drill_stack: Vec<(String, String, Camera2d)>,
    /// Active adcode override synced from drill-down or config.
    pub active_adcode: String,
    /// Currently hovered region key.
    pub hovered_region: Option<String>,
    /// Currently selected region key.
    pub selected_region: Option<String>,
    /// Currently hovered marker ID.
    pub hovered_marker: Option<String>,
    /// Currently selected marker ID.
    pub selected_marker: Option<String>,
    /// Currently hovered clickable industry element ID.
    pub hovered_element: Option<String>,
    /// Currently selected clickable industry element ID.
    pub selected_element: Option<String>,
    /// Last viewport rect rendered for hit-testing & pan/zoom.
    pub last_rect: Option<Rect>,
    /// Last rendered screen rect of the top-left `← 返回上一级` button (when drilled down).
    pub last_back_rect: Option<Rect>,
    /// Last `focused_center` observed so external search-box updates animate smoothly.
    pub last_focused_center: Option<[f64; 2]>,
    /// Last explicit config signature for `active_adcode` syncing.
    pub last_cfg_adcode: String,
    /// Last zoom/center synced from external config overrides.
    pub last_cfg_camera: Option<([f64; 2], f64)>,
    /// Pending GeoJSON scope awaiting arrival to auto-run `Camera2d::fit_bounds`.
    pub pending_fit_scope: Option<String>,
    /// Whether the user has manually panned, zoomed, or flown away from the auto-fitted camera.
    pub user_moved_camera: bool,
    /// Whether this layer currently displays continuously animated overlays (wind, flylines, etc.).
    pub overlay_animating: bool,
    /// Last custom GeoJSON key synced for auto-fitting uploaded/remote custom maps.
    pub last_custom_geo_key: Option<String>,
    /// Synced camera-lock flag (`锁定视角`).
    pub lock_camera: bool,
    /// Synced inverse right-click return flag (`!right_click_back`, defaults to false = enabled).
    pub right_click_back_disabled: bool,
    /// Synced drill animation duration in seconds (`切换时长`).
    pub drill_duration_sec: f64,
    /// Synced per-side drill-down viewport padding `[top, right, bottom, left]` in px (`视窗内边距`).
    pub drill_padding: [f32; 4],
    /// Last computed root outline viewport padding `[top, right, bottom, left]` (includes `内边距` & `轴` insets).
    pub last_outline_pad: [f32; 4],
    /// Whether this layer is an outline preset (`map-china`/`map-world`/`map-usa`/`map-custom`).
    pub is_outline_layer: bool,
    /// Cached offscreen Gaussian KDE heatmap texture handle.
    pub heatmap_cache: heatmap::HeatmapCache,
    /// Persistent bilinear U/V wind vector-field particle simulation state.
    pub wind_state: wind_field::WindFieldState,
    /// Reusable scratch buffer for per-frame `tile_signature` comparison.
    scratch_sig_buf: String,
}

/// Returns whether `raw` points at one of the built-in `/api/map2d/geo/{china,100000,world,usa}`
/// endpoints already loaded via `region_scope` (so legacy saved boards never double-paint them as a
/// cyan custom GeoJSON overlay on top of GIS themes).
fn is_builtin_geo_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let path = trimmed
        .split('?')
        .next()
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    matches!(
        path.to_ascii_lowercase().as_str(),
        "/api/map2d/geo/china"
            | "/api/map2d/geo/100000"
            | "/api/map2d/geo/world"
            | "/api/map2d/geo/usa"
    )
}

/// Normalizes a GeoJSON cache key, preserving case for `url:` and `inline:` custom sources.
fn normalize_geo_key(scope: &str) -> String {
    let trimmed = scope.trim();
    if trimmed.starts_with("url:") || trimmed.starts_with("inline:") {
        trimmed.to_owned()
    } else {
        trimmed.to_ascii_lowercase()
    }
}

fn fnv1a_hash_str(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// Canonical root adcode/scope key for a region scope.
const fn default_root_adcode(scope: RegionScope) -> &'static str {
    match scope {
        RegionScope::China => "100000",
        RegionScope::World => "world",
        RegionScope::Usa => "usa",
        RegionScope::Custom => "custom",
    }
}

/// Clamps distant cartographic outliers (Nansha reefs at lat 3.4° in full China pack,
/// high Arctic/Antarctica in full World pack, Aleutian wraparound in full USA pack) so
/// built-in root views frame mainland landmasses tightly without breaking synthetic or
/// single-region GeoJSON fixtures.
fn normalize_root_bounds(scope: RegionScope, raw: GeoBounds) -> GeoBounds {
    match scope {
        RegionScope::China
            if raw.max_lon - raw.min_lon > 40.0
                && raw.max_lat > 45.0
                && raw.min_lat < GeoBounds::CHINA.min_lat =>
        {
            GeoBounds {
                min_lon: raw.min_lon.max(GeoBounds::CHINA.min_lon),
                min_lat: raw.min_lat.max(GeoBounds::CHINA.min_lat),
                max_lon: raw.max_lon.min(GeoBounds::CHINA.max_lon),
                max_lat: raw.max_lat.min(GeoBounds::CHINA.max_lat),
            }
        }
        RegionScope::World if raw.max_lon - raw.min_lon > 250.0 => GeoBounds {
            min_lon: raw.min_lon.max(GeoBounds::WORLD.min_lon),
            min_lat: raw.min_lat.max(GeoBounds::WORLD.min_lat),
            max_lon: raw.max_lon.min(GeoBounds::WORLD.max_lon),
            max_lat: raw.max_lat.min(GeoBounds::WORLD.max_lat),
        },
        RegionScope::Usa if raw.max_lon - raw.min_lon > 80.0 => GeoBounds {
            min_lon: raw.min_lon.max(GeoBounds::USA.min_lon),
            min_lat: raw.min_lat.max(GeoBounds::USA.min_lat),
            max_lon: raw.max_lon.min(GeoBounds::USA.max_lon),
            max_lat: raw.max_lat.min(GeoBounds::USA.max_lat),
        },
        _ => raw,
    }
}

/// Returns whether `code` represents the top-level root view of `scope`.
fn is_root_adcode(code: &str, scope: RegionScope) -> bool {
    let trimmed = code.trim();
    trimmed.is_empty()
        || trimmed == default_root_adcode(scope)
        || (scope == RegionScope::China && trimmed == "china")
}

/// Shared multi-layer 2D map runtime owned by `TwinSurfaceState`.
#[derive(Debug, Default)]
pub struct Map2dRuntime {
    /// Per-layer interactive states keyed by `LayerNode::id`.
    layers: FxHashMap<String, Map2dLayerState>,
    /// Cached parsed GeoJSON collections keyed by scope/adcode (`"china"`, `"world"`, `"usa"`, `"330000"`).
    geojson_cache: FxHashMap<String, GeoCollection>,
    /// Scopes already requested from the host fetch loop.
    requested_geo: FxHashSet<String>,
    /// Pending GeoJSON scope fetch requests drained by WASM host.
    pending_geo_requests: Vec<String>,
    /// Pending raster/vector tile fetch requests drained by WASM host.
    pending_tile_requests: Vec<TileRequest>,
    /// Decoded Mapbox Vector Tile (`.pbf`/`.mvt`) cache keyed by tile cache key (`DEF-MAP2D-07`).
    mvt_cache: mvt::MvtTileCache,
    /// Local element/POI icon URLs already queued for fetching.
    requested_icons: FxHashSet<String>,
    /// Pending outgoing interaction events emitted to JS.
    pending_events: Vec<Map2dEvent>,
    /// Cached local vector basemap detail lines (`basemap-vectors.json`).
    basemap_vectors: Option<basemap::BasemapVectors>,
    /// Cached local Chinese place/marine labels (`basemap-labels.json`).
    basemap_labels: Option<basemap::BasemapLabels>,
    /// Fallback China silhouette built once lazily.
    fallback_china: Option<GeoCollection>,
    /// Fallback 4-region custom map sample built once lazily.
    fallback_custom: Option<GeoCollection>,
    /// Map layer IDs painted during the current frame (used to clear stale `overlay_animating`).
    drawn_this_frame: FxHashSet<String>,
    /// Whether `begin_frame` was called for the active frame pass.
    frame_active: bool,
    /// Latest runtime clock (seconds) observed from painting or interaction calls.
    last_elapsed_sec: f64,
    /// Last refresh timestamp (seconds) per periodic remote GeoJSON key (`geoJsonRefreshSec`).
    geo_refresh_last_sec: FxHashMap<String, f64>,
}

impl Map2dRuntime {
    /// Creates an empty runtime.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Decodes and registers a Mapbox Vector Tile v2 (`.pbf`/`.mvt`) payload under `cache_key`.
    ///
    /// # Errors
    /// Returns a descriptive error if the protobuf or gzip stream cannot be decoded.
    pub fn register_mvt_tile(&mut self, cache_key: &str, bytes: &[u8]) -> Result<usize, String> {
        let tile = mvt::decode_mvt_tile(bytes).map_err(|err| err.to_string())?;
        let feat_count: usize = tile.layers.iter().map(|l| l.features.len()).sum();
        self.mvt_cache.insert(cache_key.to_owned(), tile);
        Ok(feat_count)
    }

    /// Returns a cached decoded MVT vector tile for `cache_key`, if registered.
    #[must_use]
    pub fn get_mvt_tile(&self, cache_key: &str) -> Option<&mvt::MvtTile> {
        self.mvt_cache.get(cache_key)
    }

    /// Marks the start of a render frame so [`Self::end_frame`] can clear stale animation flags
    /// on layers that were hidden or deleted.
    pub fn begin_frame(&mut self) {
        self.drawn_this_frame.clear();
        self.frame_active = true;
    }

    /// Marks the end of a render frame, clearing `overlay_animating` and pending tweens for any
    /// layer not painted during this frame so idle FPS never stays pinned after hiding/deleting a map.
    pub fn end_frame(&mut self) {
        if !self.frame_active {
            return;
        }
        self.frame_active = false;
        for (id, state) in &mut self.layers {
            if !self.drawn_this_frame.contains(id) {
                state.overlay_animating = false;
                state.tween = None;
            }
        }
    }

    /// Registers a fetched GeoJSON `FeatureCollection` or basemap vector/label JSON document.
    ///
    /// # Errors
    ///
    /// Returns an error message when JSON parsing fails or no polygon features are present.
    pub fn register_geojson(&mut self, scope_or_adcode: &str, json: &str) -> Result<usize, String> {
        let key = normalize_geo_key(scope_or_adcode);
        if key == "basemap-vectors" || key == "basemap" {
            let parsed = basemap::BasemapVectors::parse_json(json)?;
            let count = parsed.feature_count();
            self.basemap_vectors = Some(parsed);
            return Ok(count);
        }
        if key == "basemap-labels" || key == "labels" {
            let parsed = basemap::BasemapLabels::parse_json(json)?;
            let count = parsed.label_count();
            self.basemap_labels = Some(parsed);
            return Ok(count);
        }
        let parsed = GeoCollection::parse_json(json)?;
        Ok(self.insert_geo_collection(&key, parsed))
    }

    /// Registers a precomputed GIS binary payload (`DTG1`, `DTV1`, or `DTL1`) produced off-thread
    /// by the standalone `map2d_gis_worker` WASM without re-running JSON parsing or triangulation
    /// on the main rendering thread.
    ///
    /// # Errors
    ///
    /// Returns an error message when binary decoding fails or the header magic is unrecognized.
    pub fn register_geo_binary(
        &mut self,
        scope_or_adcode: &str,
        bytes: &[u8],
    ) -> Result<usize, String> {
        let key = normalize_geo_key(scope_or_adcode);
        let kind = digitaltwin_map2d_gis_worker::detect_binary_kind(bytes)
            .ok_or_else(|| "unrecognized GIS binary payload magic".to_owned())?;
        match kind {
            digitaltwin_map2d_gis_worker::GeoBinaryKind::BasemapVectors => {
                let parsed = basemap::BasemapVectors::from_binary(bytes)?;
                let count = parsed.feature_count();
                self.basemap_vectors = Some(parsed);
                Ok(count)
            }
            digitaltwin_map2d_gis_worker::GeoBinaryKind::BasemapLabels => {
                let parsed = basemap::BasemapLabels::from_binary(bytes)?;
                let count = parsed.label_count();
                self.basemap_labels = Some(parsed);
                Ok(count)
            }
            digitaltwin_map2d_gis_worker::GeoBinaryKind::GeoCollection => {
                let parsed = GeoCollection::from_binary(bytes)?;
                Ok(self.insert_geo_collection(&key, parsed))
            }
        }
    }

    fn insert_geo_collection(&mut self, key: &str, parsed: GeoCollection) -> usize {
        let count = parsed.features.len();
        let bounds = parsed.bounds;
        self.geojson_cache.insert(key.to_owned(), parsed);
        // Auto-fit any layer waiting on this GeoJSON pack (e.g. drill-down to 330000 / 330100 or custom URL).
        if let Some(target_bounds) = bounds {
            for state in self.layers.values_mut() {
                if state.pending_fit_scope.as_deref() == Some(key) {
                    state.pending_fit_scope = None;
                    if let Some(rect) = state.last_rect {
                        let from = state.camera.unwrap_or_default();
                        let pad = if state.drill_padding.iter().any(|&v| v > 0.0) {
                            state.drill_padding
                        } else {
                            [DEFAULT_FIT_PADDING_PX; 4]
                        };
                        let target = Camera2d::fit_bounds_insets(
                            target_bounds,
                            rect,
                            pad,
                            from.projection,
                            0.5,
                            14.0,
                        );
                        let duration_sec = if state.drill_duration_sec > 0.05 {
                            state.drill_duration_sec
                        } else {
                            DEFAULT_TWEEN_DURATION_MS / 1000.0
                        };
                        state.tween = Some(CameraTween {
                            from,
                            to: target,
                            start_sec: self.last_elapsed_sec,
                            duration_sec,
                        });
                    }
                }
            }
        }
        count
    }

    /// Returns whether a GeoJSON scope or basemap pack is already cached.
    #[must_use]
    pub fn has_geojson(&self, scope: &str) -> bool {
        let key = normalize_geo_key(scope);
        match key.as_str() {
            "basemap-vectors" | "basemap" => self.basemap_vectors.is_some(),
            "basemap-labels" | "labels" => self.basemap_labels.is_some(),
            _ => self.geojson_cache.contains_key(&key),
        }
    }

    /// Marks a tile cache key as failed on layers tracking it in flight (or all layers as fallback).
    pub fn mark_tile_failed(&mut self, key: &str) {
        let mut matched = false;
        for state in self.layers.values_mut() {
            if state.tiles.tracks_in_flight(key) {
                state.tiles.mark_failed(key);
                matched = true;
            }
        }
        if !matched {
            for state in self.layers.values_mut() {
                state.tiles.mark_failed(key);
            }
        }
    }

    /// Clears a previously requested GeoJSON scope after a transient network/server failure so it may retry.
    pub fn mark_geo_failed(&mut self, scope: &str) {
        let key = normalize_geo_key(scope);
        if !self.has_geojson(&key) {
            self.requested_geo.remove(&key);
        }
    }

    /// Drains all evicted tile texture keys across map layers so the renderer can release GPU handles.
    pub fn drain_evicted_tile_keys(&mut self) -> Vec<String> {
        let mut evicted = Vec::new();
        for state in self.layers.values_mut() {
            if !state.tiles.evicted_keys.is_empty() {
                evicted.append(&mut state.tiles.evicted_keys);
            }
        }
        evicted
    }

    /// Drains all pending raster tile requests queued during painting.
    pub fn drain_tile_requests(&mut self) -> Vec<TileRequest> {
        std::mem::take(&mut self.pending_tile_requests)
    }

    /// Drains all pending GeoJSON scope fetch requests.
    pub fn drain_geo_requests(&mut self) -> Vec<String> {
        std::mem::take(&mut self.pending_geo_requests)
    }

    /// Drains all outgoing [`Map2dEvent`] interaction events.
    pub fn drain_events(&mut self) -> Vec<Map2dEvent> {
        std::mem::take(&mut self.pending_events)
    }

    /// Starts a smooth 500ms ease-out camera flight to `(lon, lat, zoom)`.
    pub fn fly_to(
        &mut self,
        layer_id: &str,
        lon: f64,
        lat: f64,
        zoom: f64,
        duration_ms: f64,
        now_sec: f64,
    ) {
        self.last_elapsed_sec = now_sec;
        let state = self.layers.entry(layer_id.to_owned()).or_default();
        state.user_moved_camera = true;
        state.pending_fit_scope = None;
        let from = state.camera.unwrap_or_default();
        let to = Camera2d {
            lon: lon.clamp(-180.0, 180.0),
            lat: lat.clamp(-85.0, 85.0),
            zoom: zoom.clamp(1.0, 18.0),
            projection: from.projection,
        };
        state.tween = Some(CameraTween {
            from,
            to,
            start_sec: now_sec,
            duration_sec: (duration_ms.max(0.0)) / 1000.0,
        });
    }

    /// Drills a map layer down to `adcode` with automatic 500ms fit-bounds tweening.
    /// Passing `"100000"` resets the drill stack back to the national root view.
    pub fn drill_to(&mut self, layer_id: &str, adcode: &str, name: &str, now_sec: f64) {
        self.last_elapsed_sec = now_sec;
        let normalized = adcode.trim().to_owned();
        if normalized.is_empty() {
            return;
        }
        let lower = normalized.to_ascii_lowercase();
        if normalized == "100000" {
            let root_bounds = self
                .geojson_cache
                .get("china")
                .and_then(|g| g.bounds)
                .map_or(GeoBounds::CHINA, |b| {
                    normalize_root_bounds(RegionScope::China, b)
                });
            let state = self.layers.entry(layer_id.to_owned()).or_default();
            let prev_cam = state.camera.unwrap_or_default();
            state.drill_stack.clear();
            state.active_adcode = "100000".to_owned();
            state.selected_region = None;
            state.pending_fit_scope = None;
            state.user_moved_camera = false;
            if let Some(rect) = state.last_rect {
                let root_pad = if state.last_outline_pad.iter().any(|&v| v > 0.0) {
                    state.last_outline_pad
                } else {
                    [18.0; 4]
                };
                let target = Camera2d::fit_bounds_insets(
                    root_bounds,
                    rect,
                    root_pad,
                    prev_cam.projection,
                    -1.0,
                    14.0,
                );
                let duration_sec = if state.drill_duration_sec > 0.05 {
                    state.drill_duration_sec
                } else {
                    DEFAULT_TWEEN_DURATION_MS / 1000.0
                };
                state.tween = Some(CameraTween {
                    from: prev_cam,
                    to: target,
                    start_sec: now_sec,
                    duration_sec,
                });
            }
            self.pending_events.push(Map2dEvent::DrillChanged {
                layer_id: layer_id.to_owned(),
                adcode: "100000".to_owned(),
                name: if name.is_empty() {
                    "全国".to_owned()
                } else {
                    name.to_owned()
                },
                depth: 0,
            });
            return;
        }
        let parent_code = self
            .layers
            .get(layer_id)
            .map(|st| st.active_adcode.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("100000")
            .to_ascii_lowercase();
        let is_leaf_county = normalized.len() == 6 && !normalized.ends_with("00");
        if is_leaf_county && !self.geojson_cache.contains_key(&lower) {
            // Synthesize a single-feature county/district GeoCollection immediately from the
            // already-loaded parent city/municipality pack so depth-3 drill-down works instantaneously
            // offline and never waits for a 404 `_full.json` fetch.
            let synthesized = self
                .geojson_cache
                .get(&parent_code)
                .and_then(|g| {
                    g.find_by_code_or_name(&normalized).or_else(|| {
                        (!name.is_empty())
                            .then(|| g.find_by_code_or_name(name))
                            .flatten()
                    })
                })
                .cloned()
                .map(GeoCollection::from_single_feature);
            if let Some(col) = synthesized {
                self.geojson_cache.insert(lower.clone(), col);
            }
        }
        let has_exact_geo = self.geojson_cache.contains_key(&lower);
        if !has_exact_geo && self.requested_geo.insert(lower.clone()) {
            self.pending_geo_requests.push(normalized.clone());
        }
        let exact_bounds = self.geojson_cache.get(&lower).and_then(|g| g.bounds);
        let fallback_bounds = self
            .geojson_cache
            .get(&parent_code)
            .and_then(|g| {
                g.find_by_code_or_name(&normalized).or_else(|| {
                    (!name.is_empty())
                        .then(|| g.find_by_code_or_name(name))
                        .flatten()
                })
            })
            .or_else(|| {
                self.geojson_cache
                    .get("china")
                    .and_then(|g| g.find_by_code_or_name(&normalized))
            })
            .map(|f| f.bounds);

        let state = self.layers.entry(layer_id.to_owned()).or_default();
        state.user_moved_camera = true;
        let prev_cam = state.camera.unwrap_or_default();
        let prev_code = if state.active_adcode.is_empty() {
            "100000".to_owned()
        } else {
            state.active_adcode.clone()
        };
        if let Some(existing_idx) = state
            .drill_stack
            .iter()
            .position(|(c, _, _)| c == &normalized)
        {
            state.drill_stack.truncate(existing_idx);
        } else if prev_code != normalized {
            let is_province = normalized.len() == 6 && normalized.ends_with("0000");
            let prev_is_city =
                prev_code.len() == 6 && prev_code.ends_with("00") && !prev_code.ends_with("0000");
            let prev_name = adcode::resolve_name_for_adcode(&prev_code)
                .unwrap_or("")
                .to_owned();
            if is_province && prev_code != "100000" {
                // Switching provinces keeps national root at depth 0 (`100000 -> province`).
                let root_entry = state
                    .drill_stack
                    .first()
                    .cloned()
                    .unwrap_or_else(|| ("100000".to_owned(), "全国".to_owned(), prev_cam));
                state.drill_stack.clear();
                state.drill_stack.push(root_entry);
            } else if is_leaf_county && prev_is_city && normalized.starts_with(&prev_code[..4]) {
                // Direct city -> child county/district drill keeps full 3-level stack (`100000 -> province -> city`).
                state.drill_stack.push((prev_code, prev_name, prev_cam));
            } else if let Some((prov_code, prov_name)) =
                adcode::resolve_province_for_adcode(&normalized)
                && prov_code != normalized
            {
                if prev_code == prov_code {
                    // Direct province/municipality -> child city/district drill keeps real province camera entry.
                    state.drill_stack.push((prev_code, prev_name, prev_cam));
                } else {
                    // Jumping straight from root or another province/city normalizes stack cleanly.
                    let root_entry = state
                        .drill_stack
                        .first()
                        .cloned()
                        .unwrap_or_else(|| ("100000".to_owned(), "全国".to_owned(), prev_cam));
                    state.drill_stack.clear();
                    state.drill_stack.push(root_entry);
                    state
                        .drill_stack
                        .push((prov_code, prov_name.to_owned(), prev_cam));
                }
            } else {
                state.drill_stack.push((prev_code, prev_name, prev_cam));
            }
        }
        state.active_adcode = normalized.clone();
        state.selected_region = Some(normalized.clone());
        if exact_bounds.is_some() {
            state.pending_fit_scope = None;
        } else {
            // Defer final tight fit until `register_geojson` delivers the exact boundary pack.
            state.pending_fit_scope = Some(lower);
        }
        if let (Some(bounds), Some(rect)) = (exact_bounds.or(fallback_bounds), state.last_rect) {
            let pad = if state.drill_padding.iter().any(|&v| v > 0.0) {
                state.drill_padding
            } else {
                [DEFAULT_FIT_PADDING_PX; 4]
            };
            let min_z = if state.is_outline_layer { -1.0 } else { 1.5 };
            let target =
                Camera2d::fit_bounds_insets(bounds, rect, pad, prev_cam.projection, min_z, 14.0);
            let duration_sec = if state.drill_duration_sec > 0.05 {
                state.drill_duration_sec
            } else {
                DEFAULT_TWEEN_DURATION_MS / 1000.0
            };
            state.tween = Some(CameraTween {
                from: prev_cam,
                to: target,
                start_sec: now_sec,
                duration_sec,
            });
        }
        self.pending_events.push(Map2dEvent::DrillChanged {
            layer_id: layer_id.to_owned(),
            adcode: normalized,
            name: name.to_owned(),
            depth: state.drill_stack.len(),
        });
    }

    /// Pops one level up the drill-down stack (triggered by return button or right-click).
    pub fn drill_back(&mut self, layer_id: &str, now_sec: f64) -> bool {
        self.last_elapsed_sec = now_sec;
        let Some((
            prev_code,
            prev_name,
            prev_cam,
            cur_cam,
            last_rect,
            drill_padding,
            last_outline_pad,
            is_outline_layer,
            drill_duration_sec,
            next_depth,
        )) = ({
            let Some(state) = self.layers.get_mut(layer_id) else {
                return false;
            };
            let Some((prev_code, prev_name, prev_cam)) = state.drill_stack.pop().or_else(|| {
                if state.active_adcode.len() == 6 && state.active_adcode != "100000" {
                    let fallback_cam = state.last_rect.map_or_else(
                        || Camera2d {
                            lon: 105.95,
                            lat: 36.75,
                            zoom: 4.65,
                            projection: state
                                .camera
                                .map_or(ProjectionMode::WebMercator, |c| c.projection),
                        },
                        |rect| {
                            Camera2d::fit_bounds(
                                GeoBounds::CHINA,
                                rect,
                                18.0,
                                state
                                    .camera
                                    .map_or(ProjectionMode::WebMercator, |c| c.projection),
                                -1.0,
                                14.0,
                            )
                        },
                    );
                    if !state.active_adcode.ends_with("00") {
                        let city_candidate = format!("{}00", &state.active_adcode[..4]);
                        if let Some(city_name) = adcode::resolve_name_for_adcode(&city_candidate) {
                            Some((city_candidate, city_name.to_owned(), fallback_cam))
                        } else if let Some((prov_code, prov_name)) =
                            adcode::resolve_province_for_adcode(&state.active_adcode)
                            && prov_code != state.active_adcode
                        {
                            Some((prov_code, prov_name.to_owned(), fallback_cam))
                        } else {
                            Some(("100000".to_owned(), "全国".to_owned(), fallback_cam))
                        }
                    } else if let Some((prov_code, prov_name)) =
                        adcode::resolve_province_for_adcode(&state.active_adcode)
                        && prov_code != state.active_adcode
                    {
                        Some((prov_code, prov_name.to_owned(), fallback_cam))
                    } else {
                        Some(("100000".to_owned(), "全国".to_owned(), fallback_cam))
                    }
                } else {
                    None
                }
            }) else {
                return false;
            };
            let cur_cam = state.camera.unwrap_or(prev_cam);
            Some((
                prev_code,
                prev_name,
                prev_cam,
                cur_cam,
                state.last_rect,
                state.drill_padding,
                state.last_outline_pad,
                state.is_outline_layer,
                state.drill_duration_sec,
                state.drill_stack.len(),
            ))
        })
        else {
            return false;
        };

        let duration_sec = if drill_duration_sec > 0.05 {
            drill_duration_sec
        } else {
            DEFAULT_TWEEN_DURATION_MS / 1000.0
        };
        let back_min_z = if is_outline_layer { -1.0 } else { 1.5 };
        let (target_cam, pending_fit_scope) = if prev_code != "100000" {
            let prev_lower = prev_code.to_ascii_lowercase();
            let exact_bounds = self.geojson_cache.get(&prev_lower).and_then(|g| g.bounds);
            if exact_bounds.is_none() {
                self.ensure_geo_requested(&prev_code);
            }
            let fallback_bounds = self
                .geojson_cache
                .get("china")
                .and_then(|g| g.find_by_code_or_name(&prev_code))
                .map(|f| f.bounds);
            let pad = if drill_padding.iter().any(|&v| v > 0.0) {
                drill_padding
            } else {
                [DEFAULT_FIT_PADDING_PX; 4]
            };
            if let (Some(b), Some(rect)) = (exact_bounds, last_rect) {
                (
                    Camera2d::fit_bounds_insets(b, rect, pad, cur_cam.projection, back_min_z, 14.0),
                    None,
                )
            } else if let (Some(b), Some(rect)) = (fallback_bounds, last_rect) {
                (
                    Camera2d::fit_bounds_insets(b, rect, pad, cur_cam.projection, back_min_z, 14.0),
                    Some(prev_lower),
                )
            } else {
                (prev_cam, Some(prev_lower))
            }
        } else {
            let root_bounds = self
                .geojson_cache
                .get("china")
                .and_then(|g| g.bounds)
                .map_or(GeoBounds::CHINA, |b| {
                    normalize_root_bounds(RegionScope::China, b)
                });
            let root_pad = if last_outline_pad.iter().any(|&v| v > 0.0) {
                last_outline_pad
            } else {
                [18.0; 4]
            };
            let target = last_rect.map_or(prev_cam, |rect| {
                Camera2d::fit_bounds_insets(
                    root_bounds,
                    rect,
                    root_pad,
                    cur_cam.projection,
                    -1.0,
                    14.0,
                )
            });
            (target, None)
        };

        if let Some(state) = self.layers.get_mut(layer_id) {
            state.active_adcode = prev_code.clone();
            state.selected_region = None;
            state.pending_fit_scope = pending_fit_scope;
            if prev_code == "100000" {
                state.user_moved_camera = false;
            }
            state.tween = Some(CameraTween {
                from: cur_cam,
                to: target_cam,
                start_sec: now_sec,
                duration_sec,
            });
        }
        self.pending_events.push(Map2dEvent::BackClicked {
            layer_id: layer_id.to_owned(),
            adcode: prev_code.clone(),
        });
        self.pending_events.push(Map2dEvent::DrillChanged {
            layer_id: layer_id.to_owned(),
            adcode: prev_code,
            name: prev_name,
            depth: next_depth,
        });
        true
    }

    /// Returns whether `pos` (in logical viewport pixels) lies inside the layer's last rendered
    /// top-left `← 返回上一级` button.
    #[must_use]
    pub fn hit_test_back_button(&self, layer_id: &str, pos: Pos2) -> bool {
        self.layers
            .get(layer_id)
            .and_then(|st| st.last_back_rect)
            .is_some_and(|r| r.contains(pos))
    }

    /// Pops one level up the drill-down stack on right-click unless `右键返回` is disabled.
    pub fn drill_back_on_right_click(&mut self, layer_id: &str, now_sec: f64) -> bool {
        if self
            .layers
            .get(layer_id)
            .is_some_and(|st| st.right_click_back_disabled)
        {
            return false;
        }
        self.drill_back(layer_id, now_sec)
    }

    /// Pans a map layer camera by screen pixel delta `(dx, dy)`.
    pub fn pan_layer(&mut self, layer_id: &str, dx: f32, dy: f32) {
        let state = self.layers.entry(layer_id.to_owned()).or_default();
        if state.lock_camera {
            return;
        }
        if let Some(cam) = &mut state.camera {
            state.user_moved_camera = true;
            state.tween = None;
            cam.pan_by_screen_delta(dx, dy);
            self.pending_events.push(Map2dEvent::CameraChanged {
                layer_id: layer_id.to_owned(),
                center: [cam.lon, cam.lat],
                zoom: cam.zoom,
            });
        }
    }

    /// Zooms a map layer smoothly around `pointer` (in screen pixels).
    pub fn zoom_layer(&mut self, layer_id: &str, zoom_delta: f64, pointer: Option<Pos2>) {
        let Some(state) = self.layers.get_mut(layer_id) else {
            return;
        };
        if state.lock_camera {
            return;
        }
        let (Some(cam), Some(rect)) = (&mut state.camera, state.last_rect) else {
            return;
        };
        state.user_moved_camera = true;
        state.tween = None;
        let anchor_ll = pointer.map(|p| cam.unproject(rect, p));
        cam.zoom = (cam.zoom + zoom_delta).clamp(1.0, 18.0);
        if let (Some(pt), Some(ll)) = (pointer, anchor_ll) {
            let new_pt = cam.project(rect, ll[0], ll[1]);
            cam.pan_by_screen_delta(pt.x - new_pt.x, pt.y - new_pt.y);
        }
        self.pending_events.push(Map2dEvent::CameraChanged {
            layer_id: layer_id.to_owned(),
            center: [cam.lon, cam.lat],
            zoom: cam.zoom,
        });
    }

    /// Returns JSON camera snapshot `{"lon":...,"lat":...,"zoom":...,"activeAdcode":...,"drillDepth":...}`.
    #[must_use]
    pub fn camera_json(&self, layer_id: &str) -> String {
        let Some(state) = self.layers.get(layer_id) else {
            return "{}".to_owned();
        };
        let cam = state.camera.unwrap_or_default();
        serde_json::json!({
            "lon": cam.lon,
            "lat": cam.lat,
            "zoom": cam.zoom,
            "activeAdcode": state.active_adcode,
            "drillDepth": state.drill_stack.len(),
        })
        .to_string()
    }

    /// Unprojects local map widget pixel coordinates `(local_x, local_y)` inside `(width, height)`
    /// back into `[lon, lat]` using the live Rust camera.
    #[must_use]
    pub fn unproject_local(
        &self,
        layer_id: &str,
        local_x: f32,
        local_y: f32,
        width: f32,
        height: f32,
    ) -> Option<[f64; 2]> {
        if width <= 1.0 || height <= 1.0 {
            return None;
        }
        let state = self.layers.get(layer_id)?;
        let cam = state.camera?;
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(width, height));
        Some(cam.unproject(rect, egui::pos2(local_x, local_y)))
    }

    /// Checks whether a layer currently has an active camera tween or animated overlay requiring redraw.
    #[must_use]
    pub fn has_active_animation(&self) -> bool {
        self.layers
            .values()
            .any(|s| s.tween.is_some() || s.overlay_animating)
    }

    /// Ensures GeoJSON or basemap JSON for a scope is queued once for fetching.
    fn ensure_geo_requested(&mut self, scope: &str) {
        let key = normalize_geo_key(scope);
        if !key.is_empty() && !self.has_geojson(&key) && self.requested_geo.insert(key.clone()) {
            self.pending_geo_requests.push(key);
        }
    }
}

/// Renders any `WidgetCategory::Map` layer using the pure-Rust `digitaltwin-map2d` engine
/// (backward-compatible wrapper treating `clicked` as both single- and double-click).
#[allow(clippy::too_many_arguments)]
pub fn paint_map2d_widget(
    runtime: &mut Map2dRuntime,
    painter: &egui::Painter,
    rect: Rect,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    allow_interact: bool,
) {
    paint_map2d_widget_interactive(
        runtime,
        painter,
        rect,
        layer,
        textures,
        elapsed_sec,
        pointer,
        clicked,
        clicked,
        allow_interact,
    );
}

/// Renders any `WidgetCategory::Map` layer with separate single-click (`clicked`) and
/// double-click (`double_clicked`) triggers so `drill_trigger == "double"` only drills on double-click.
#[allow(clippy::too_many_arguments)]
pub fn paint_map2d_widget_interactive(
    runtime: &mut Map2dRuntime,
    painter: &egui::Painter,
    rect: Rect,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    double_clicked: bool,
    allow_interact: bool,
) {
    if !rect.is_positive() {
        return;
    }

    runtime.last_elapsed_sec = elapsed_sec;
    runtime.drawn_this_frame.insert(layer.id.clone());
    let cfg =
        WhaleMap2dConfig::from_widget_config(layer.preset_id.as_deref(), &layer.widget_config);
    let is_outline = WhaleMap2dConfig::is_outline_preset(layer.preset_id.as_deref());
    let base_scope = cfg.region_scope.api_slug();
    let is_world_relief = matches!(
        layer.preset_id.as_deref(),
        Some("map-world-1" | "map-world-2")
    ) || (cfg.outline.transparent_bg
        && cfg.region_scope == RegionScope::World
        && theme::parse_css_color(&cfg.outline.base_fill_color, egui::Color32::WHITE).a() == 0);
    let root_adcode = default_root_adcode(cfg.region_scope);

    // Resolve optional custom GeoJSON (inline JSON or remote `geoJsonUrl`) and WFS (`wfsUrl`)
    // independently so both overlays can coexist on the same 2D GIS map.
    // Ignore built-in `/api/map2d/geo/{china,world,usa}` URLs on non-custom scopes so legacy
    // saved GIS maps never double-paint a cyan custom overlay over theme borders.
    let wfs_geo_key: Option<String> = if !cfg.wfs_url.trim().is_empty() {
        let key = format!("url:{}", cfg.wfs_url.trim());
        runtime.ensure_geo_requested(&key);
        Some(key)
    } else {
        None
    };
    let custom_geo_key: Option<String> = if let Some(inline_raw) = cfg
        .custom_geo_json
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let key_prop = cfg.geo_json_key_prop.trim();
        let key = format!(
            "inline:{:016x}:{}",
            fnv1a_hash_str(inline_raw),
            if key_prop.is_empty() {
                "name"
            } else {
                key_prop
            }
        );
        if !runtime.geojson_cache.contains_key(&key)
            && let Ok(parsed) = GeoCollection::parse_json_with_key_prop(inline_raw, key_prop)
        {
            runtime.geojson_cache.insert(key.clone(), parsed);
        }
        Some(key)
    } else if !cfg.geo_json_url.trim().is_empty()
        && (cfg.region_scope == RegionScope::Custom || !is_builtin_geo_url(&cfg.geo_json_url))
    {
        let key = format!("url:{}", cfg.geo_json_url.trim());
        runtime.ensure_geo_requested(&key);
        if cfg.geo_json_refresh_sec > 0 && elapsed_sec > 0.0 {
            let interval = f64::from(cfg.geo_json_refresh_sec);
            let last = runtime
                .geo_refresh_last_sec
                .entry(key.clone())
                .or_insert(elapsed_sec);
            if elapsed_sec - *last >= interval {
                *last = elapsed_sec;
                let refresh_req = format!("refresh:{key}");
                if !runtime.pending_geo_requests.contains(&refresh_req) {
                    runtime.pending_geo_requests.push(refresh_req);
                }
            }
        }
        Some(key)
    } else if cfg.region_scope == RegionScope::Custom {
        wfs_geo_key.clone()
    } else {
        None
    };

    if cfg.region_scope != RegionScope::Custom {
        runtime.ensure_geo_requested(base_scope);
    }
    if !is_root_adcode(&cfg.active_adcode, cfg.region_scope) {
        runtime.ensure_geo_requested(&cfg.active_adcode);
    }
    if !is_outline && cfg.basemap_visible && !cfg.hidden_groups.iter().any(|g| g == "basemap") {
        runtime.ensure_geo_requested("basemap-vectors");
        runtime.ensure_geo_requested("basemap-labels");
    }

    if runtime.fallback_china.is_none() && cfg.region_scope == RegionScope::China {
        runtime.fallback_china = Some(geojson::builtin_china_fallback());
    }
    if runtime.fallback_custom.is_none() && cfg.region_scope == RegionScope::Custom {
        runtime.fallback_custom = Some(geojson::builtin_custom_sample());
    }

    // Read base & active GeoJSON references cleanly before mutating per-layer state.
    let init_active_bounds = if !is_root_adcode(&cfg.active_adcode, cfg.region_scope) {
        runtime
            .geojson_cache
            .get(&cfg.active_adcode.to_ascii_lowercase())
            .and_then(|g| g.bounds)
    } else {
        None
    };
    let custom_bounds = custom_geo_key
        .as_deref()
        .and_then(|k| runtime.geojson_cache.get(k))
        .and_then(|g| g.bounds);
    let base_bounds = init_active_bounds
        .or_else(|| {
            if cfg.region_scope == RegionScope::Custom {
                custom_bounds.or_else(|| runtime.fallback_custom.as_ref().and_then(|g| g.bounds))
            } else {
                runtime
                    .geojson_cache
                    .get(base_scope)
                    .and_then(|g| g.bounds)
                    .map(|b| normalize_root_bounds(cfg.region_scope, b))
            }
        })
        .or(match cfg.region_scope {
            RegionScope::China | RegionScope::Custom => Some(GeoBounds::CHINA),
            RegionScope::Usa => Some(GeoBounds::USA),
            RegionScope::World => Some(GeoBounds::WORLD),
        });

    let state = runtime.layers.entry(layer.id.clone()).or_default();
    state.last_rect = Some(rect);
    state.lock_camera = cfg.lock_camera;
    state.right_click_back_disabled = !cfg.right_click_back;
    state.drill_duration_sec = (cfg.drill_duration_ms.clamp(100.0, 3000.0)) / 1000.0;
    state.drill_padding = cfg.drill_padding;
    tiles::write_tile_signature(&mut state.scratch_sig_buf, &cfg);
    state.tiles.ensure_signature(&state.scratch_sig_buf);

    // Sync external `active_adcode` changes from Inspector / region picker (skip spurious tween on frame 1).
    let is_initial_frame = state.camera.is_none();
    let cfg_adcode_changed = state.last_cfg_adcode != cfg.active_adcode;
    let external_adcode_update =
        !is_initial_frame && cfg_adcode_changed && state.active_adcode != cfg.active_adcode;
    if cfg_adcode_changed {
        state.last_cfg_adcode = cfg.active_adcode.clone();
        if !cfg.active_adcode.is_empty() {
            state.active_adcode = cfg.active_adcode.clone();
            if is_root_adcode(&cfg.active_adcode, cfg.region_scope) {
                state.selected_region = None;
            }
        }
    }

    let auto_bottom = if cfg.outline.show_axis { 28.0 } else { 18.0 };
    let auto_left = if cfg.outline.show_axis { 38.0 } else { 18.0 };
    let outline_pad: [f32; 4] = [
        if cfg.outline.padding.top_mode == "custom" {
            cfg.outline.padding.top_px.clamp(0.0, 400.0)
        } else {
            18.0
        },
        if cfg.outline.padding.right_mode == "custom" {
            cfg.outline.padding.right_px.clamp(0.0, 400.0)
        } else {
            18.0
        },
        if cfg.outline.padding.bottom_mode == "custom" {
            cfg.outline.padding.bottom_px.clamp(0.0, 400.0)
        } else {
            auto_bottom
        },
        if cfg.outline.padding.left_mode == "custom" {
            cfg.outline.padding.left_px.clamp(0.0, 400.0)
        } else {
            auto_left
        },
    ];
    let outline_min_z = cfg.min_zoom.min(-1.0);
    state.last_outline_pad = outline_pad;
    state.is_outline_layer = is_outline;

    let mut camera = match state.camera {
        Some(mut cam) => {
            if is_world_relief && !state.user_moved_camera && state.tween.is_none() {
                cam = Camera2d::fit_world_relief(rect, cfg.min_zoom, cfg.max_zoom);
            } else if is_outline
                && !state.user_moved_camera
                && state.tween.is_none()
                && is_root_adcode(&state.active_adcode, cfg.region_scope)
                && let Some(b) = base_bounds
            {
                cam = Camera2d::fit_bounds_insets(
                    b,
                    rect,
                    outline_pad,
                    cfg.projection,
                    outline_min_z,
                    cfg.max_zoom,
                );
            } else {
                cam.projection = cfg.projection;
            }
            cam
        }
        None => {
            let default_preset = cfg.camera_presets.iter().find(|p| p.is_default);
            let init = if let Some(preset) = default_preset {
                Camera2d {
                    lon: preset.center[0].clamp(-180.0, 180.0),
                    lat: preset.center[1].clamp(-85.0, 85.0),
                    zoom: preset.zoom.clamp(cfg.min_zoom, cfg.max_zoom),
                    projection: cfg.projection,
                }
            } else if is_world_relief {
                Camera2d::fit_world_relief(rect, cfg.min_zoom, cfg.max_zoom)
            } else if is_outline && let Some(b) = base_bounds {
                Camera2d::fit_bounds_insets(
                    b,
                    rect,
                    outline_pad,
                    cfg.projection,
                    outline_min_z,
                    cfg.max_zoom,
                )
            } else if let Some(b) = base_bounds {
                Camera2d::fit_bounds(b, rect, 18.0, cfg.projection, cfg.min_zoom, cfg.max_zoom)
            } else {
                Camera2d {
                    lon: cfg.center[0],
                    lat: cfg.center[1],
                    zoom: cfg.zoom,
                    projection: cfg.projection,
                }
            };
            state.camera = Some(init);
            state.last_cfg_camera = Some((cfg.center, cfg.zoom));
            init
        }
    };

    // React to explicit config center/zoom updates (GIS Inspector edits or camera preset jumps).
    // Outline maps have no center/zoom inspector controls and auto-fit bounds with `outline.padding`.
    let cfg_cam = (cfg.center, cfg.zoom);
    let cfg_camera_changed = !is_outline
        && state.last_cfg_camera.is_some_and(|(prev_c, prev_z)| {
            (prev_c[0] - cfg_cam.0[0]).abs() > 1e-5
                || (prev_c[1] - cfg_cam.0[1]).abs() > 1e-5
                || (prev_z - cfg_cam.1).abs() > 1e-4
        });
    if cfg_camera_changed {
        state.last_cfg_camera = Some(cfg_cam);
        state.user_moved_camera = true;
        state.tween = Some(CameraTween {
            from: camera,
            to: Camera2d {
                lon: cfg.center[0].clamp(-180.0, 180.0),
                lat: cfg.center[1].clamp(-85.0, 85.0),
                zoom: cfg.zoom.clamp(cfg.min_zoom, cfg.max_zoom),
                projection: cfg.projection,
            },
            start_sec: elapsed_sec,
            duration_sec: DEFAULT_TWEEN_DURATION_MS / 1000.0,
        });
    } else if state.last_cfg_camera.is_none() || is_outline {
        state.last_cfg_camera = Some(cfg_cam);
    }

    // React to external search-box focus updates with smooth 500ms ease-out tween.
    if cfg.focused_center != state.last_focused_center {
        state.last_focused_center = cfg.focused_center;
        if let Some([lon, lat]) = cfg.focused_center {
            state.user_moved_camera = true;
            state.tween = Some(CameraTween {
                from: camera,
                to: Camera2d {
                    lon,
                    lat,
                    zoom: cfg.zoom.max(camera.zoom).clamp(cfg.min_zoom, cfg.max_zoom),
                    projection: cfg.projection,
                },
                start_sec: elapsed_sec,
                duration_sec: DEFAULT_TWEEN_DURATION_MS / 1000.0,
            });
        }
    }

    let mut tween_finished_cam: Option<Camera2d> = None;
    if let Some(tween) = state.tween {
        let (next_cam, done) = tween.sample(elapsed_sec);
        camera = next_cam;
        if done {
            state.tween = None;
            tween_finished_cam = Some(camera);
        }
    }
    // Auto-fit when a custom GeoJSON source changes on `map-custom`.
    let custom_key_changed =
        cfg.region_scope == RegionScope::Custom && state.last_custom_geo_key != custom_geo_key;
    if custom_key_changed {
        state.last_custom_geo_key = custom_geo_key.clone();
        if let Some(ref key) = custom_geo_key {
            if let Some(bounds) = custom_bounds {
                let target = Camera2d::fit_bounds_insets(
                    bounds,
                    rect,
                    outline_pad,
                    cfg.projection,
                    outline_min_z,
                    cfg.max_zoom,
                );
                state.tween = Some(CameraTween {
                    from: camera,
                    to: target,
                    start_sec: elapsed_sec,
                    duration_sec: state.drill_duration_sec.max(0.1),
                });
            } else {
                state.pending_fit_scope = Some(key.clone());
            }
        }
    }
    state.camera = Some(camera);
    if let Some(done_cam) = tween_finished_cam {
        runtime.pending_events.push(Map2dEvent::CameraChanged {
            layer_id: layer.id.clone(),
            center: [done_cam.lon, done_cam.lat],
            zoom: done_cam.zoom,
        });
    }

    let effective_adcode = if state.active_adcode.is_empty() {
        root_adcode.to_owned()
    } else {
        state.active_adcode.clone()
    };
    let can_drill_back =
        !state.drill_stack.is_empty() || !is_root_adcode(&effective_adcode, cfg.region_scope);
    let is_hidden = |group: &str| cfg.hidden_groups.iter().any(|g| g == group);
    let has_pulsing_marker = !is_hidden("markers")
        && cfg.marker_layer_style.visible
        && camera.zoom >= cfg.marker_layer_style.min_zoom
        && camera.zoom <= cfg.marker_layer_style.max_zoom
        && cfg.markers.iter().any(|m| {
            m.shape.as_deref() == Some("pulse")
                || state.selected_marker.as_deref() == Some(m.id.as_str())
                || cfg.focused_marker_id.as_deref() == Some(m.id.as_str())
        });
    let has_flow_polyline = !is_hidden("polylines")
        && cfg.polyline_layer_style.visible
        && !cfg.polylines.is_empty()
        && (cfg.polyline_layer_style.line_anim_enabled
            || (cfg.polyline_layer_style.pattern_anim_enabled
                && cfg
                    .polylines
                    .iter()
                    .any(|p| matches!(p.pattern.as_deref(), Some("stripe" | "arrow")))));
    let has_anim_flyline = !is_hidden("flylines")
        && cfg.flyline_layer_style.visible
        && cfg
            .flylines
            .iter()
            .any(|f| f.animate.unwrap_or(cfg.flyline_layer_style.animate));
    let has_rotating_element = !is_hidden("elements")
        && cfg
            .elements
            .iter()
            .any(|el| el.visible && (el.auto_rotate || el.water_ball_enabled));
    let has_path_anim = !is_hidden("path-anims") && !cfg.path_animations.is_empty();
    let has_outline_carousel = cfg.outline.display_anim.enabled
        || (cfg.outline.show_tooltip
            && cfg.outline.tooltip.enabled
            && cfg.outline.tooltip.cycle_tooltip);
    let has_wind = cfg.wind_field_enabled && !is_hidden("wind-field");
    let has_wave = cfg.weather_wave.enabled
        && !is_hidden("weather-wave")
        && camera.zoom >= cfg.weather_wave.min_zoom
        && camera.zoom <= cfg.weather_wave.max_zoom;
    let has_military_anim =
        !is_hidden("military-plots") && cfg.military_plots.iter().any(|m| m.animate);
    state.overlay_animating = if is_outline {
        cfg.outline.show_breathing
            || has_outline_carousel
            || (cfg.outline.show_flylines && has_anim_flyline)
            || (cfg.outline.show_routes && has_flow_polyline)
            || (cfg.outline.show_markers && has_pulsing_marker)
            || has_path_anim
            || has_rotating_element
    } else {
        has_wind
            || has_wave
            || has_anim_flyline
            || has_path_anim
            || has_flow_polyline
            || has_pulsing_marker
            || has_rotating_element
            || has_military_anim
    };
    if !is_root_adcode(&effective_adcode, cfg.region_scope) {
        runtime.ensure_geo_requested(&effective_adcode);
    }

    let mut cfg_eff = cfg.clone();
    cfg_eff.active_adcode = effective_adcode.clone();

    let clipped = painter.with_clip_rect(rect);
    let custom_geo_ref = custom_geo_key
        .as_deref()
        .and_then(|k| runtime.geojson_cache.get(k));
    let base_geo_ref = if cfg.region_scope == RegionScope::Custom {
        custom_geo_ref.or(runtime.fallback_custom.as_ref())
    } else {
        runtime.geojson_cache.get(base_scope).or(
            if cfg.region_scope == RegionScope::China && is_outline {
                runtime.fallback_china.as_ref()
            } else {
                None
            },
        )
    };
    let active_geo_ref = if !is_root_adcode(&effective_adcode, cfg.region_scope) {
        runtime
            .geojson_cache
            .get(&effective_adcode.to_ascii_lowercase())
    } else {
        None
    };
    let gis_overlay_geo_ref = if !is_outline && cfg.region_scope != RegionScope::Custom {
        custom_geo_ref
    } else {
        None
    };
    let gis_wfs_geo_ref = if !is_outline && cfg.region_scope != RegionScope::Custom {
        wfs_geo_key
            .as_deref()
            .and_then(|k| runtime.geojson_cache.get(k))
    } else {
        None
    };

    let mut queued_icons: Vec<String> = Vec::new();
    let mut icon_cb = |url_or_key: &str| {
        let trimmed = url_or_key.trim();
        if trimmed.is_empty() {
            return;
        }
        let key_check = if trimmed.starts_with("map2d:icon:") {
            std::borrow::Cow::Borrowed(trimmed)
        } else {
            std::borrow::Cow::Owned(format!("map2d:icon:{trimmed}"))
        };
        if !runtime.requested_icons.contains(key_check.as_ref()) {
            queued_icons.push(trimmed.to_owned());
        }
    };

    if external_adcode_update
        && let Some(st) = runtime.layers.get_mut(&layer.id)
        && let Some(cur_cam) = st.camera
    {
        if is_root_adcode(&cfg.active_adcode, cfg.region_scope) {
            st.drill_stack.clear();
            st.selected_region = None;
            st.pending_fit_scope = None;
            st.user_moved_camera = false;
        } else if cfg.active_adcode.len() == 6 && cfg.active_adcode.ends_with("0000") {
            let root_cam = st
                .drill_stack
                .first()
                .map(|(_, _, c)| *c)
                .unwrap_or(cur_cam);
            st.drill_stack.clear();
            st.drill_stack
                .push(("100000".to_owned(), "全国".to_owned(), root_cam));
        }
        let target_bounds = if is_root_adcode(&cfg.active_adcode, cfg.region_scope) {
            if cfg.region_scope == RegionScope::Custom {
                custom_bounds
                    .or_else(|| runtime.fallback_custom.as_ref().and_then(|g| g.bounds))
                    .or(Some(GeoBounds::CHINA))
            } else {
                runtime
                    .geojson_cache
                    .get(base_scope)
                    .and_then(|g| g.bounds)
                    .map(|b| normalize_root_bounds(cfg.region_scope, b))
                    .or(match cfg.region_scope {
                        RegionScope::China | RegionScope::Custom => Some(GeoBounds::CHINA),
                        RegionScope::Usa => Some(GeoBounds::USA),
                        RegionScope::World => Some(GeoBounds::WORLD),
                    })
            }
        } else {
            let lower = cfg.active_adcode.to_ascii_lowercase();
            let exact = runtime.geojson_cache.get(&lower).and_then(|g| g.bounds);
            if exact.is_none() {
                st.pending_fit_scope = Some(lower);
            }
            exact.or_else(|| {
                runtime
                    .geojson_cache
                    .get(base_scope)
                    .and_then(|g| g.find_by_code_or_name(&cfg.active_adcode))
                    .map(|f| f.bounds)
            })
        };
        if let Some(bounds) = target_bounds {
            let pad_insets = if is_root_adcode(&cfg.active_adcode, cfg.region_scope) {
                outline_pad
            } else if st.drill_padding.iter().any(|&v| v > 0.0) {
                st.drill_padding
            } else {
                [DEFAULT_FIT_PADDING_PX; 4]
            };
            st.tween = Some(CameraTween {
                from: cur_cam,
                to: Camera2d::fit_bounds_insets(
                    bounds,
                    rect,
                    pad_insets,
                    cfg.projection,
                    if is_outline {
                        outline_min_z
                    } else {
                        cfg.min_zoom
                    },
                    cfg.max_zoom,
                ),
                start_sec: elapsed_sec,
                duration_sec: if st.drill_duration_sec > 0.05 {
                    st.drill_duration_sec
                } else {
                    DEFAULT_TWEEN_DURATION_MS / 1000.0
                },
            });
        }
    }

    let state = runtime.layers.entry(layer.id.clone()).or_default();
    let outcome = if is_outline {
        paint_outline::paint_outline_map(
            &clipped,
            rect,
            camera,
            &cfg_eff,
            &layer.id,
            &mut state.heatmap_cache,
            textures,
            &mut icon_cb,
            active_geo_ref.or(base_geo_ref),
            elapsed_sec,
            if allow_interact { pointer } else { None },
            allow_interact && (clicked || double_clicked),
            &mut state.hovered_region,
            &state.selected_region,
            &mut state.hovered_marker,
            &state.selected_marker,
            &mut state.hovered_element,
            &state.selected_element,
            can_drill_back,
        )
    } else {
        paint_gis::paint_gis_map(
            &clipped,
            rect,
            camera,
            &cfg_eff,
            &layer.id,
            &mut state.tiles,
            &mut runtime.pending_tile_requests,
            &mut state.heatmap_cache,
            &mut state.wind_state,
            textures,
            Some(&runtime.mvt_cache),
            &mut icon_cb,
            base_geo_ref,
            active_geo_ref,
            gis_overlay_geo_ref,
            gis_wfs_geo_ref,
            runtime.basemap_vectors.as_ref(),
            runtime.basemap_labels.as_ref(),
            elapsed_sec,
            if allow_interact { pointer } else { None },
            allow_interact && (clicked || double_clicked),
            &mut state.hovered_region,
            &state.selected_region,
            &mut state.hovered_marker,
            &state.selected_marker,
            &mut state.hovered_element,
            &state.selected_element,
            can_drill_back,
            state.tween.map(|t| t.to),
        )
    };
    drop(icon_cb);
    if let Some(st) = runtime.layers.get_mut(&layer.id) {
        st.last_back_rect = outcome.back_button_rect;
    }
    for icon_token in queued_icons {
        let (key, url) = if icon_token.starts_with("map2d:icon:") {
            let Some(extracted) = tiles::extract_icon_url_from_key(&icon_token) else {
                continue;
            };
            (icon_token.clone(), extracted.to_owned())
        } else {
            (format!("map2d:icon:{icon_token}"), icon_token.clone())
        };
        if runtime.requested_icons.insert(key.clone()) {
            runtime.pending_tile_requests.push(TileRequest {
                layer_id: layer.id.clone(),
                key,
                url,
                preset: "icon".to_owned(),
                z: 0,
                x: 0,
                y: 0,
            });
        }
    }

    if outcome.back_clicked {
        runtime.drill_back(&layer.id, elapsed_sec);
    } else if let Some(mk) = outcome.clicked_marker {
        if let Some(st) = runtime.layers.get_mut(&layer.id) {
            st.selected_marker = Some(mk.id.clone());
        }
        runtime.pending_events.push(Map2dEvent::MarkerClicked {
            layer_id: layer.id.clone(),
            marker_id: mk.id,
            name: mk.name,
            popup_layer_id: mk.popup_layer_id,
        });
    } else if let Some(el) = outcome.clicked_element {
        if let Some(st) = runtime.layers.get_mut(&layer.id) {
            st.selected_marker = None;
            st.selected_element = Some(el.id.clone());
        }
        runtime.pending_events.push(Map2dEvent::ElementClicked {
            layer_id: layer.id.clone(),
            element_id: el.id,
            name: el.name,
            popup_layer_id: el.popup_layer_id,
        });
    } else if let Some((adcode_opt, name)) = outcome.clicked_region {
        // Fall back to static China 3-level name->adcode lookup when GeoJSON packs omit `adcode`.
        let resolved_code = adcode_opt
            .filter(|c| !c.trim().is_empty())
            .or_else(|| adcode::resolve_adcode_for_name(&name, Some(&effective_adcode)));
        let key = resolved_code.clone().unwrap_or_else(|| name.clone());
        if let Some(st) = runtime.layers.get_mut(&layer.id) {
            st.selected_marker = None;
            st.selected_region = Some(key);
        }
        runtime.pending_events.push(Map2dEvent::RegionSelected {
            layer_id: layer.id.clone(),
            adcode: resolved_code.clone(),
            name: name.clone(),
            popup_layer_id: cfg
                .admin_popup_layer_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
        });
        let region_drill_blocked = resolved_code
            .as_deref()
            .is_some_and(|code| cfg.drill_disabled_adcodes.iter().any(|d| d == code));
        let drill_triggered = if cfg.drill_trigger.eq_ignore_ascii_case("single") {
            clicked || double_clicked
        } else {
            double_clicked
        };
        if cfg.drill_enabled
            && drill_triggered
            && !region_drill_blocked
            && let Some(code) = resolved_code
            && code.len() == 6
            && code != effective_adcode
        {
            let target_depth: u8 = if code.ends_with("0000") {
                1
            } else if code.ends_with("00") {
                2
            } else {
                3
            };
            let max_depth = cfg.outline.max_drill_depth.clamp(1, 3);
            if target_depth <= max_depth {
                runtime.drill_to(&layer.id, &code, &name, elapsed_sec);
            }
        }
    } else if allow_interact
        && (clicked || double_clicked)
        && pointer.is_some_and(|p| rect.contains(p))
        && let Some(st) = runtime.layers.get_mut(&layer.id)
    {
        st.selected_marker = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::{WidgetCategory, WidgetConfig, WidgetStyle};

    #[test]
    fn projection_round_trips_web_mercator_and_plate_carree() {
        for mode in [ProjectionMode::WebMercator, ProjectionMode::PlateCarree] {
            for (lon, lat) in [(120.1551, 30.2741), (-74.006, 40.7128), (0.0, 0.0)] {
                let [nx, ny] = proj::project_norm(lon, lat, mode);
                let [rlon, rlat] = proj::unproject_norm(nx, ny, mode);
                assert!((rlon - lon).abs() < 1e-4, "lon mismatch for {mode:?}");
                assert!((rlat - lat).abs() < 1e-4, "lat mismatch for {mode:?}");
            }
        }
    }

    #[test]
    fn geodesic_distance_and_area_match_expected_ranges() {
        let d = proj::haversine_distance_m([120.1551, 30.2741], [116.3919, 39.9071]);
        assert!(
            d > 1_050_000.0 && d < 1_200_000.0,
            "HZ->BJ distance was {d}"
        );
        let area = proj::spherical_polygon_area_m2(&[
            [120.0, 30.0],
            [121.0, 30.0],
            [121.0, 31.0],
            [120.0, 31.0],
        ]);
        let km2 = area / 1_000_000.0;
        assert!(
            km2 > 10_000.0 && km2 < 11_500.0,
            "1deg box area was {km2} km2"
        );
    }

    #[test]
    fn tile_lru_enforces_256_entry_cap_and_expands_all_protocols() {
        let mut cache = TileLruCache::default();
        for i in 0..300u32 {
            cache.record_loaded(6, i, 0, format!("k-{i}"));
        }
        assert_eq!(cache.len(), MAX_TILES_PER_MAP);
        assert!(cache.get_key(6, 0, 0).is_none());
        assert!(cache.get_key(6, 299, 0).is_some());

        let mut cfg = WhaleMap2dConfig::for_preset(Some("map-gis-darkblue"));
        assert_eq!(
            expand_tile_url(&cfg, 4, 13, 6),
            "/api/map2d/tile/darkblue/4/13/6"
        );

        cfg.imagery_protocol = ImageryProtocol::TiandituWmts;
        cfg.tianditu_key = "abc123".to_owned();
        let wmts = expand_tile_url(&cfg, 4, 13, 6);
        assert!(wmts.starts_with("/api/map2d/tile-proxy?url="));
        assert!(wmts.contains("tianditu"));
    }

    #[test]
    fn earcutr_inverted_mask_punches_region_hole_out_of_viewport() {
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 600.0));
        let cam = Camera2d {
            lon: 105.0,
            lat: 35.0,
            zoom: 4.0,
            projection: ProjectionMode::WebMercator,
        };
        let hole: Vec<[f64; 2]> = vec![[100.0, 30.0], [110.0, 30.0], [110.0, 40.0], [100.0, 40.0]];
        let mesh = build_inverted_mask_mesh(
            rect,
            &[hole.as_slice()],
            cam,
            egui::Color32::from_rgba_unmultiplied(0, 0, 0, 160),
        )
        .expect("inverted mask mesh should triangulate");
        assert!(mesh.indices.len() >= 12);
        assert_eq!(mesh.vertices.len(), 8);
    }

    #[test]
    fn theme_and_filter_rgba_mutates_pixels_for_darkblue_and_grayscale() {
        let mut px = [200u8, 120, 80, 255];
        apply_theme_and_filter_rgba(&mut px, MapTheme::DarkBlue, &MapFilter::default());
        assert!(px[2] > px[0], "darkblue theme should boost blue over red");

        let mut gray_px = [220u8, 80, 40, 255];
        let filter = MapFilter {
            enabled: true,
            grayscale: 100.0,
            ..MapFilter::default()
        };
        apply_theme_and_filter_rgba(&mut gray_px, MapTheme::Basic, &filter);
        assert!((i16::from(gray_px[0]) - i16::from(gray_px[1])).abs() <= 2);
        assert!((i16::from(gray_px[1]) - i16::from(gray_px[2])).abs() <= 2);
    }

    #[test]
    fn paints_gis_and_outline_maps_and_triggers_drill_down_tween() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let mut runtime = Map2dRuntime::new();
        let sample_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "浙江省", "adcode": 330000, "center": [120.1, 29.2] },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[118.0,27.0],[123.0,27.0],[123.0,31.5],[118.0,31.5],[118.0,27.0]]]
                }
            }]
        }"#;
        let count = runtime
            .register_geojson("china", sample_geo)
            .expect("parse");
        assert_eq!(count, 1);

        let wc = WidgetConfig {
            content: Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "theme": "darkblue",
                        "maskMode": "dim-outside",
                        "drillEnabled": true,
                        "windFieldEnabled": true,
                        "militaryPlots": [{
                            "id": "mp-1",
                            "name": "主攻",
                            "kind": "attack-arrow",
                            "points": [[118.5, 28.0], [122.0, 30.5]]
                        }],
                        "heatPoints": [{ "lon": 120.1, "lat": 30.2, "value": 95 }],
                        "measure": {
                            "mode": "distance",
                            "points": [[120.1, 30.2], [116.4, 39.9]]
                        }
                    }
                })
                .to_string(),
            ),
            ..WidgetConfig::default()
        };
        let layer = LayerNode {
            id: "gis-1".into(),
            name: "GIS深蓝".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-darkblue".into()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.4, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: wc,
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let input = egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        };
        ctx.begin_pass(input);
        let painter = ctx.layer_painter(egui::LayerId::background());
        let textures = FxHashMap::default();
        paint_map2d_widget(
            &mut runtime,
            &painter,
            rect,
            &layer,
            &textures,
            1.2,
            None,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();

        assert!(!out.shapes.is_empty());
        assert!(!runtime.drain_tile_requests().is_empty());

        runtime.drill_to("gis-1", "330000", "浙江省", 1.2);
        assert!(runtime.has_active_animation());
        assert!(runtime.drill_back("gis-1", 1.8));
        runtime.drill_to("gis-1", "330000", "浙江省", 2.0);
        runtime.drill_to("gis-1", "100000", "全国", 2.2);
        assert!(runtime.camera_json("gis-1").contains("\"drillDepth\":0"));
    }

    #[test]
    fn loads_real_china_geojson_with_cached_triangulation_and_inverted_mask() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo/china-provinces.geojson");
        let raw = std::fs::read_to_string(&path).expect("read real china-provinces.geojson");
        let geo = GeoCollection::parse_json(&raw).expect("parse real china geojson");
        assert!(geo.features.len() >= 34);
        let zj = geo.find_by_code_or_name("330000").expect("find Zhejiang");
        assert!(zj.name.contains("浙江"));

        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 600.0));
        let cam = Camera2d::fit_bounds(
            zj.bounds,
            rect,
            120.0,
            ProjectionMode::WebMercator,
            1.5,
            14.0,
        );
        for poly in &zj.polygons {
            if poly.outer.len() >= 3 {
                assert!(
                    geojson::triangulate_polygon_mesh(poly, cam, rect, egui::Color32::BLUE)
                        .is_some()
                );
            }
        }
        let zj_rings: Vec<&[[f64; 2]]> = zj.polygons.iter().map(|p| p.outer.as_slice()).collect();
        let mask = build_inverted_mask_mesh(
            rect,
            &zj_rings,
            cam,
            egui::Color32::from_rgba_unmultiplied(0, 0, 0, 160),
        );
        assert!(
            mask.is_some(),
            "real Zhejiang inverted mask should triangulate"
        );
        let hit = geo
            .hit_test(120.1551, 30.2741)
            .expect("Hangzhou hits Zhejiang");
        assert_eq!(hit.adcode.as_deref(), Some("330000"));
    }

    #[test]
    fn outline_datum_matching_does_not_conflate_missing_adcodes_and_drain_evicted_works() {
        let mut cfg = WhaleMap2dConfig::for_preset(Some("map-china"));
        cfg.tianditu_key = "k1".to_owned();
        let sig1 = tiles::tile_signature(&cfg);
        cfg.tianditu_key = "k2".to_owned();
        let sig2 = tiles::tile_signature(&cfg);
        assert_ne!(
            sig1, sig2,
            "changing TianDiTu key must invalidate tile signature"
        );

        let mut rt = Map2dRuntime::new();
        let st = rt.layers.entry("m1".to_owned()).or_default();
        for i in 0..260u32 {
            st.tiles.record_loaded(5, i, 0, format!("tile-{i}"));
        }
        let evicted = rt.drain_evicted_tile_keys();
        assert_eq!(evicted.len(), 4);
        assert!(rt.drain_evicted_tile_keys().is_empty());

        let geo_json = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "name": "Alpha" },
                    "geometry": { "type": "Polygon", "coordinates": [[[100,30],[105,30],[105,35],[100,35],[100,30]]] }
                },
                {
                    "type": "Feature",
                    "properties": { "name": "Beta" },
                    "geometry": { "type": "Polygon", "coordinates": [[[110,30],[115,30],[115,35],[110,35],[110,30]]] }
                }
            ]
        }"#;
        let geo = GeoCollection::parse_json(geo_json).expect("parse");
        let mut out_cfg = WhaleMap2dConfig::for_preset(Some("map-custom"));
        out_cfg.outline.data = vec![config::OutlineRegionDatum {
            name: "Alpha".to_owned(),
            adcode: None,
            value: 100.0,
            lon_lat: None,
            tooltip: None,
        }];
        out_cfg.outline.color_mode = "custom".to_owned();
        out_cfg.outline.ranges = vec![config::ChoroplethRange {
            max: Some(150.0),
            fill_color: "#ff0000".to_owned(),
            ..config::ChoroplethRange::default()
        }];
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 400.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let cam = Camera2d::fit_bounds(
            geo.bounds.expect("bounds"),
            rect,
            20.0,
            ProjectionMode::WebMercator,
            1.0,
            12.0,
        );
        let mut heat_cache = heatmap::HeatmapCache::default();
        let empty_tex = FxHashMap::default();
        let mut noop_icons = |_: &str| {};
        paint_outline::paint_outline_map(
            &painter,
            rect,
            cam,
            &out_cfg,
            "test-outline",
            &mut heat_cache,
            &empty_tex,
            &mut noop_icons,
            Some(&geo),
            0.0,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
        );
        let mut out = ctx.end_pass();
        let red_meshes = out
            .shapes
            .iter()
            .filter(|s| match &s.shape {
                egui::Shape::Mesh(m) => m
                    .vertices
                    .first()
                    .is_some_and(|v| v.color == egui::Color32::from_rgb(255, 0, 0)),
                _ => false,
            })
            .count();
        out.textures_delta.clear();
        assert_eq!(
            red_meshes, 1,
            "only Alpha should match datum without adcode, got {red_meshes}"
        );
    }

    #[test]
    fn builds_all_nine_military_symbol_contours() {
        let pts = [
            egui::pos2(100.0, 100.0),
            egui::pos2(200.0, 120.0),
            egui::pos2(260.0, 220.0),
            egui::pos2(160.0, 240.0),
        ];
        for kind in [
            MilitaryPlotKind::StraightArrow,
            MilitaryPlotKind::DoubleArrow,
            MilitaryPlotKind::AttackArrow,
            MilitaryPlotKind::AttackArrowSwallow,
            MilitaryPlotKind::DiagonalArrow,
            MilitaryPlotKind::SquadCombat,
            MilitaryPlotKind::AssaultDirection,
            MilitaryPlotKind::Sector,
            MilitaryPlotKind::GatheringPlace,
        ] {
            let contour = military::build_symbol_contour(kind, &pts);
            assert!(
                contour.len() >= 3,
                "military plot {kind:?} produced empty contour"
            );
        }
    }

    #[test]
    fn kde_heatmap_grid_and_gradient_lut_produce_smooth_superposition() {
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 480.0));
        let cam = Camera2d {
            lon: 120.0,
            lat: 30.0,
            zoom: 6.0,
            projection: ProjectionMode::WebMercator,
        };
        let pts = vec![
            HeatPoint {
                lon: 119.95,
                lat: 30.0,
                value: 80.0,
            },
            HeatPoint {
                lon: 120.05,
                lat: 30.0,
                value: 80.0,
            },
        ];
        let (gw, gh, field) = heatmap::compute_kde_grid(rect, cam, &pts, 48.0, 0.9);
        assert!(gw >= 64 && gh >= 48);
        assert_eq!(field.len(), gw * gh);
        let peak = field.iter().copied().fold(0.0_f32, f32::max);
        assert!(
            (peak - 1.0).abs() < 1e-3,
            "normalized peak should be 1.0, got {peak}"
        );
        let corner = field[0];
        let center = field[(gh / 2) * gw + (gw / 2)];
        assert!(
            center > 0.7 && corner < 0.05,
            "expected smooth Gaussian falloff: center={center}, corner={corner}"
        );

        let lut = heatmap::build_gradient_lut(&["#0000ff".to_owned(), "#ff0000".to_owned()]);
        assert_eq!(lut[0][3], 0, "zero density must be transparent");
        assert_eq!(lut[255][0], 255, "max density should be red");
    }

    #[test]
    fn wind_field_bilinear_uv_sampling_and_particle_advection() {
        let synoptic = wind_field::WindUvGrid::east_asia_synoptic();
        let (u_jet, _) = synoptic.sample_uv(115.0, 39.0);
        let (u_trade, _) = synoptic.sample_uv(115.0, 14.0);
        assert!(
            u_jet > 4.0,
            "expected strong westerly jet at 39N, got {u_jet}"
        );
        assert!(
            u_trade < -1.0,
            "expected easterly trades at 14N, got {u_trade}"
        );

        let custom_json = r#"{
            "nx": 2,
            "ny": 2,
            "bounds": [100, 20, 110, 30],
            "u": [0, 10, 0, 10],
            "v": [0, 0, 20, 20]
        }"#;
        let grid = wind_field::WindUvGrid::from_json(custom_json).expect("parse custom uv");
        let (cu, cv) = grid.sample_uv(105.0, 25.0);
        assert!(
            (cu - 5.0).abs() < 1e-3 && (cv - 10.0).abs() < 1e-3,
            "bilinear mid got ({cu}, {cv})"
        );

        let gfs_json = r#"[
            {"header":{"nx":2,"ny":2,"lo1":100,"la1":30,"dx":10,"dy":10},"data":[4,4,4,4]},
            {"header":{"nx":2,"ny":2,"lo1":100,"la1":30,"dx":10,"dy":10},"data":[2,2,2,2]}
        ]"#;
        let gfs = wind_field::WindUvGrid::from_json(gfs_json).expect("parse gfs uv");
        assert_eq!(gfs.sample_uv(105.0, 25.0), (4.0, 2.0));

        let mut st = wind_field::WindFieldState::default();
        let bounds = GeoBounds {
            min_lon: 100.0,
            max_lon: 110.0,
            min_lat: 20.0,
            max_lat: 30.0,
        };
        st.step(bounds, 40, 1.5, 0.05, Some(gfs_json));
        st.step(bounds, 40, 1.5, 0.05, Some(gfs_json));
        assert_eq!(st.particles().len(), 40);
        assert!(
            st.particles().iter().any(|p| p.trail.len() >= 2),
            "particles should retain multi-segment drifting trails"
        );
    }

    #[test]
    fn name_to_adcode_fallback_drills_city_to_county_and_respects_disabled_list() {
        assert_eq!(
            adcode::resolve_adcode_for_name("杭州市", Some("330000")).as_deref(),
            Some("330100")
        );
        assert_eq!(
            adcode::resolve_adcode_for_name("东城区", Some("110000")).as_deref(),
            Some("110101")
        );

        let mut runtime = Map2dRuntime::new();
        // Simulated Zhejiang city GeoJSON pack lacking feature `adcode` properties.
        let zj_no_adcode = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "杭州市" },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[118.3,29.1],[120.7,29.1],[120.7,30.6],[118.3,30.6],[118.3,29.1]]]
                }
            }]
        }"#;
        runtime
            .register_geojson("330000", zj_no_adcode)
            .expect("register zj");

        let layer = LayerNode {
            id: "gis-drill".to_owned(),
            name: "GIS".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-darkblue".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 400.0, 1.0],
            color: [0.1, 0.4, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(
                    serde_json::json!({
                        "__whaleMap2d": {
                            "activeAdcode": "330000",
                            "center": [119.5, 29.85],
                            "zoom": 7.0,
                            "drillEnabled": true
                        }
                    })
                    .to_string(),
                ),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 400.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut runtime,
            &painter,
            rect,
            &layer,
            &FxHashMap::default(),
            0.0,
            Some(rect.center()),
            true,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();

        let events = runtime.drain_events();
        assert!(
            events.iter().any(
                |e| matches!(e, Map2dEvent::DrillChanged { adcode, .. } if adcode == "330100")
            ),
            "clicking 杭州市 without adcode should drill to 330100, events={events:?}"
        );

        // Verify per-region `drillDisabledAdcodes` blocks drill-down while still emitting RegionSelected.
        let mut blocked_layer = layer.clone();
        blocked_layer.id = "gis-blocked".to_owned();
        blocked_layer.widget_config.content = Some(
            serde_json::json!({
                "__whaleMap2d": {
                    "activeAdcode": "330000",
                    "center": [119.5, 29.85],
                    "zoom": 7.0,
                    "drillEnabled": true,
                    "drillDisabledAdcodes": ["330100"]
                }
            })
            .to_string(),
        );
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut runtime,
            &painter,
            rect,
            &blocked_layer,
            &FxHashMap::default(),
            0.1,
            Some(rect.center()),
            true,
            true,
        );
        let mut out2 = ctx.end_pass();
        out2.textures_delta.clear();
        let blocked_events = runtime.drain_events();
        assert!(blocked_events.iter().any(
            |e| matches!(e, Map2dEvent::RegionSelected { adcode: Some(c), .. } if c == "330100")
        ));
        assert!(
            !blocked_events
                .iter()
                .any(|e| matches!(e, Map2dEvent::DrillChanged { .. }))
        );
    }

    #[test]
    fn gfs_north_to_south_order_and_non_finite_rejection_work() {
        // Row 0 is northernmost latitude `la1 = 30` (u = 15, v = 5), row 1 is `20` (u = -5, v = -3).
        let gfs_n2s = r#"[
            {"header":{"nx":2,"ny":2,"lo1":100,"la1":30,"dx":10,"dy":10},"data":[15,15,-5,-5]},
            {"header":{"nx":2,"ny":2,"lo1":100,"la1":30,"dx":10,"dy":10},"data":[5,5,-3,-3]}
        ]"#;
        let grid = wind_field::WindUvGrid::from_json(gfs_n2s).expect("parse gfs n2s");
        assert_eq!(grid.sample_uv(105.0, 30.0), (15.0, 5.0));
        assert_eq!(grid.sample_uv(105.0, 20.0), (-5.0, -3.0));

        // Reject overflowing non-finite floats so particles never become NaN/Inf.
        let bad_inf = r#"{
            "nx": 2,
            "ny": 2,
            "bounds": [100, 20, 110, 30],
            "u": [1e40, 1, 1, 1],
            "v": [0, 0, 0, 0]
        }"#;
        assert!(wind_field::WindUvGrid::from_json(bad_inf).is_none());
    }

    #[test]
    fn unsorted_choropleth_ranges_icon_requests_and_hidden_groups_behave_correctly() {
        let mut runtime = Map2dRuntime::new();
        let layer = LayerNode {
            id: "outline-r2".to_owned(),
            name: "中国地图".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-china".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.15, 0.53, 0.92],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(
                    serde_json::json!({
                        "__whaleMap2d": {
                            "markers": [{
                                "id": "poi-1",
                                "name": "机场",
                                "lon": 104.2,
                                "lat": 35.8,
                                "iconUrl": "/kits/map2d/icons/poi/theme-airport.webp"
                            }],
                            "elements": [{
                                "id": "el-1",
                                "name": "风机",
                                "iconUrl": "/kits/map2d/icons/element/wind.webp",
                                "lon": 108.0,
                                "lat": 34.0,
                                "size": 28
                            }],
                            "heatPoints": [{ "lon": 104.2, "lat": 35.8, "value": 90 }],
                            "hiddenGroups": ["circles", "admin-china"],
                            "outline": {
                                "showHeatmap": true,
                                "showMarkers": true,
                                "colorMode": "custom",
                                "ranges": [
                                    { "max": 100, "fillColor": "#ef4444" },
                                    { "max": 50, "fillColor": "#22c55e" }
                                ]
                            }
                        }
                    })
                    .to_string(),
                ),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut runtime,
            &painter,
            rect,
            &layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();

        let reqs = runtime.drain_tile_requests();
        assert!(
            reqs.iter()
                .any(|r| r.key == "map2d:icon:/kits/map2d/icons/element/wind.webp")
        );
        assert!(
            reqs.iter()
                .any(|r| r.key == "map2d:icon:/kits/map2d/icons/poi/theme-airport.webp")
        );
        assert!(tiles::is_icon_texture_key(
            "map2d:icon:/kits/map2d/icons/element/wind.webp"
        ));
        assert!(!tiles::is_icon_texture_key("map2d:darkblue:f0:4/13/6"));

        // Second frame must not re-queue already requested icon URLs.
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut runtime,
            &painter,
            rect,
            &layer,
            &FxHashMap::default(),
            0.1,
            None,
            false,
            true,
        );
        let mut out2 = ctx.end_pass();
        out2.textures_delta.clear();
        assert!(runtime.drain_tile_requests().is_empty());
    }

    #[test]
    fn choropleth_range_supports_optional_min_and_preserves_legacy_saves() {
        let legacy: config::ChoroplethRange =
            serde_json::from_str(r##"{"max":100,"fillColor":"#112233"}"##).expect("legacy json");
        assert_eq!(legacy.min, None);
        assert_eq!(legacy.max, Some(100.0));

        let ranges = vec![
            config::ChoroplethRange {
                min: None,
                max: None,
                fill_color: "#000001".to_owned(),
                ..config::ChoroplethRange::default()
            },
            config::ChoroplethRange {
                min: Some(50.0),
                max: None,
                fill_color: "#000002".to_owned(),
                ..config::ChoroplethRange::default()
            },
            config::ChoroplethRange {
                min: None,
                max: Some(50.0),
                fill_color: "#000003".to_owned(),
                ..config::ChoroplethRange::default()
            },
            config::ChoroplethRange {
                min: Some(20.0),
                max: Some(50.0),
                fill_color: "#000004".to_owned(),
                ..config::ChoroplethRange::default()
            },
            config::ChoroplethRange {
                min: Some(100.0),
                max: Some(10.0),
                fill_color: "#deadbe".to_owned(),
                ..config::ChoroplethRange::default()
            },
        ];
        let sorted = paint_outline::sorted_choropleth_ranges(&ranges);
        assert_eq!(
            paint_outline::match_sorted_choropleth_range(&sorted, 30.0)
                .map(|r| r.fill_color.as_str()),
            Some("#000004")
        );
        assert_eq!(
            paint_outline::match_sorted_choropleth_range(&sorted, 10.0)
                .map(|r| r.fill_color.as_str()),
            Some("#000003")
        );
        assert_eq!(
            paint_outline::match_sorted_choropleth_range(&sorted, 75.0)
                .map(|r| r.fill_color.as_str()),
            Some("#000002")
        );

        let gapped = vec![config::ChoroplethRange {
            min: Some(50.0),
            max: Some(100.0),
            fill_color: "#ff0000".to_owned(),
            ..config::ChoroplethRange::default()
        }];
        let gapped_sorted = paint_outline::sorted_choropleth_ranges(&gapped);
        assert!(paint_outline::match_sorted_choropleth_range(&gapped_sorted, 20.0).is_none());
        assert!(paint_outline::match_sorted_choropleth_range(&gapped_sorted, 120.0).is_none());
        assert!(paint_outline::match_sorted_choropleth_range(&gapped_sorted, 50.0).is_some());
    }

    #[test]
    fn round4_fit_bounds_pending_city_fit_world_relief_idle_perf_and_label_culling() {
        // 1. Proportional padding frames Zhejiang ~z=6.5–7.5 and Hangzhou ~z=8.0–9.5.
        let card = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let zj_bounds = GeoBounds {
            min_lon: 118.0,
            min_lat: 27.1,
            max_lon: 123.0,
            max_lat: 31.2,
        };
        let zj_cam = Camera2d::fit_bounds(
            zj_bounds,
            card,
            DEFAULT_FIT_PADDING_PX,
            ProjectionMode::WebMercator,
            1.5,
            14.0,
        );
        assert!(
            zj_cam.zoom >= 6.4 && zj_cam.zoom <= 7.6,
            "unexpected Zhejiang card zoom {}",
            zj_cam.zoom
        );
        let board = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0));
        let hz_bounds = GeoBounds {
            min_lon: 118.3,
            min_lat: 29.1,
            max_lon: 120.7,
            max_lat: 30.6,
        };
        let hz_cam = Camera2d::fit_bounds(
            hz_bounds,
            board,
            DEFAULT_FIT_PADDING_PX,
            ProjectionMode::WebMercator,
            1.5,
            14.0,
        );
        assert!(
            hz_cam.zoom >= 8.5 && hz_cam.zoom <= 10.5,
            "unexpected Hangzhou board zoom {}",
            hz_cam.zoom
        );

        // 2. City drill-down queues 330100, builds 100000->330000->330100 stack, and auto-fits on register_geojson.
        let mut rt = Map2dRuntime::new();
        let st = rt.layers.entry("m1".to_owned()).or_default();
        st.last_rect = Some(board);
        st.camera = Some(Camera2d::fit_bounds(
            GeoBounds::CHINA,
            board,
            18.0,
            ProjectionMode::WebMercator,
            1.5,
            14.0,
        ));
        rt.drill_to("m1", "330100", "杭州市", 1.0);
        let reqs = rt.drain_geo_requests();
        assert_eq!(reqs, vec!["330100".to_owned()]);
        let st = rt.layers.get("m1").expect("layer");
        assert_eq!(st.drill_stack.len(), 2);
        assert_eq!(st.drill_stack[0].0, "100000");
        assert_eq!(st.drill_stack[1].0, "330000");
        assert_eq!(st.pending_fit_scope.as_deref(), Some("330100"));

        let hz_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "西湖区", "adcode": 330106 },
                "geometry": { "type": "Polygon", "coordinates": [[[118.3,29.1],[120.7,29.1],[120.7,30.6],[118.3,30.6],[118.3,29.1]]] }
            }]
        }"#;
        rt.register_geojson("330100", hz_geo).expect("register hz");
        let st = rt.layers.get("m1").expect("layer");
        assert!(st.pending_fit_scope.is_none());
        let tw = st
            .tween
            .expect("register_geojson must launch fit_bounds tween");
        assert!(
            tw.to.zoom >= 8.5,
            "expected city-level zoom after register_geojson, got {}",
            tw.to.zoom
        );

        // Re-entering province 330000 truncates stack back to depth 1 (not depth 3).
        rt.drill_to("m1", "330000", "浙江省", 2.0);
        assert_eq!(rt.layers.get("m1").expect("layer").drill_stack.len(), 1);

        // Cross-province city jump from 330000 -> 320100 normalizes stack to 100000 -> 320000 (depth 2),
        // and drilling back emits the real parent province name ("江苏省") instead of "".
        rt.drill_to("m1", "320100", "南京市", 2.5);
        let st = rt.layers.get("m1").expect("layer");
        assert_eq!(st.drill_stack.len(), 2);
        assert_eq!(st.drill_stack[0].0, "100000");
        assert_eq!(st.drill_stack[1].0, "320000");
        assert_eq!(st.drill_stack[1].1, "江苏省");
        let _ = rt.drain_events();
        assert!(rt.drill_back("m1", 3.0));
        let back_evs = rt.drain_events();
        assert!(back_evs.iter().any(|e| matches!(
            e,
            Map2dEvent::DrillChanged { adcode, name, depth: 1, .. } if adcode == "320000" && name == "江苏省"
        )));

        // Direct province -> city drill also stores resolved province name on stack.
        rt.drill_to("m1", "320100", "南京市", 3.2);
        let st = rt.layers.get("m1").expect("layer");
        assert_eq!(st.drill_stack[1].1, "江苏省");

        // 3. World relief preset defaults to exact 9/16 centered PlateCarree + activeAdcode="world".
        let wr = WhaleMap2dConfig::for_preset(Some("map-world-1"));
        assert_eq!(wr.projection, ProjectionMode::PlateCarree);
        assert_eq!(wr.active_adcode, "world");
        assert_eq!(wr.center, [0.0, 0.0]);
        assert!(!wr.outline.show_breathing);
        let wr_light = WhaleMap2dConfig::for_preset(Some("map-world-2"));
        assert_eq!(wr_light.outline.label_color, "#0f172a");
        let relief_rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 810.0));
        let wr_cam = Camera2d::fit_world_relief(relief_rect, 1.5, 18.0);
        assert!((wr_cam.lat - 0.0).abs() < 1e-6);
        assert!((wr_cam.world_px() - 1080.0).abs() < 1e-3);
        let eq_px = wr_cam.project(relief_rect, 0.0, 0.0);
        let lon_90 = wr_cam.project(relief_rect, 90.0, 0.0);
        let lat_90 = wr_cam.project(relief_rect, 0.0, 90.0);
        let dx = (lon_90.x - eq_px.x).abs();
        let dy = (lat_90.y - eq_px.y).abs();
        assert!(
            (dx - dy).abs() < 1.5,
            "PlateCarree 90° lon ({dx}) must equal 90° lat ({dy})"
        );

        // Antarctica must not trigger hover tooltip on blank ocean of world relief overlay.
        let world_ant_geo = GeoCollection::parse_json(r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "NAME_ZH": "南极洲", "LABEL_X": 35.9, "LABEL_Y": -79.8 },
                "geometry": { "type": "Polygon", "coordinates": [[[-180,-85],[180,-85],[180,-65],[-180,-65],[-180,-85]]] }
            },{
                "type": "Feature",
                "properties": { "NAME_ZH": "俄罗斯", "LABEL_X": 44.7, "LABEL_Y": 58.2 },
                "geometry": { "type": "Polygon", "coordinates": [[[-180,50],[180,50],[180,75],[-180,75],[-180,50]]] }
            }]
        }"#).expect("world sample");
        assert!(
            (world_ant_geo.features[1].center[0] - 44.7).abs() < 1e-4,
            "LABEL_X should be preferred over bbox center"
        );
        let ant_pt = wr_cam.project(relief_rect, 0.0, -75.0);
        let ctx_wr = egui::Context::default();
        ctx_wr.begin_pass(egui::RawInput {
            screen_rect: Some(relief_rect),
            ..Default::default()
        });
        let painter_wr = ctx_wr.layer_painter(egui::LayerId::background());
        let mut hov_wr = None;
        let mut heat_wr = heatmap::HeatmapCache::default();
        let mut noop = |_: &str| {};
        paint_outline::paint_outline_map(
            &painter_wr,
            relief_rect,
            wr_cam,
            &wr,
            "wr-test",
            &mut heat_wr,
            &FxHashMap::default(),
            &mut noop,
            Some(&world_ant_geo),
            0.0,
            Some(ant_pt),
            false,
            &mut hov_wr,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
        );
        let mut out_wr = ctx_wr.end_pass();
        out_wr.textures_delta.clear();
        assert!(
            hov_wr.is_none(),
            "Antarctica must be ignored during world-relief hit-test, got {hov_wr:?}"
        );

        // Self-heal legacy world save with poisoned activeAdcode="100000".
        let legacy_world = WidgetConfig {
            content: Some(
                r#"{"__whaleMap2d":{"regionScope":"world","activeAdcode":"100000"}}"#.to_owned(),
            ),
            ..WidgetConfig::default()
        };
        let healed = WhaleMap2dConfig::from_widget_config(Some("map-world-1"), &legacy_world);
        assert_eq!(healed.active_adcode, "world");
        assert_eq!(healed.projection, ProjectionMode::PlateCarree);

        // 4. Static default China outline map does NOT spin overlay_animating.
        let static_china = LayerNode {
            id: "static-cn".into(),
            name: "中国地图".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-china".into()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.15, 0.53, 0.92],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let mut rt_idle = Map2dRuntime::new();
        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(card),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt_idle,
            &painter,
            card,
            &static_china,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(
            !rt_idle.has_active_animation(),
            "static default map must not spin continuous animation"
        );

        // 5. AABB label collision culling rejects overlapping rects.
        let mut placed = Vec::new();
        assert!(paint_gis::try_place_label(
            &mut placed,
            Rect::from_min_size(Pos2::ZERO, egui::vec2(40.0, 16.0))
        ));
        assert!(!paint_gis::try_place_label(
            &mut placed,
            Rect::from_min_size(egui::pos2(20.0, 8.0), egui::vec2(40.0, 16.0))
        ));
        assert!(paint_gis::try_place_label(
            &mut placed,
            Rect::from_min_size(egui::pos2(80.0, 0.0), egui::vec2(40.0, 16.0))
        ));

        // 6. Real china-provinces.geojson outer vs shared border edge classification.
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo/china-provinces.geojson");
        let raw = std::fs::read_to_string(&path).expect("read china geojson");
        let geo = GeoCollection::parse_json(&raw).expect("parse china geojson");
        let mut shared_edges = 0usize;
        let mut outer_edges = 0usize;
        for f in &geo.features {
            for p in &f.polygons {
                for &is_outer in &p.outer_edges {
                    if is_outer {
                        outer_edges += 1;
                    } else {
                        shared_edges += 1;
                    }
                }
            }
        }
        assert!(
            shared_edges > 5000 && outer_edges > 5000,
            "expected both shared ({shared_edges}) and outer ({outer_edges}) edges"
        );
    }

    #[test]
    fn hidpi_visible_tiles_supersampling_physical_snap_and_tile_cap() {
        let board = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0));
        let cam = Camera2d {
            lon: 104.2,
            lat: 35.8,
            zoom: 4.0,
            projection: ProjectionMode::WebMercator,
        };

        // Physical tile zoom formula: ceil(zoom + log2(dpr) + log2(resolution_scale)).
        assert_eq!(cam.physical_tile_zoom(0, 18, 1.0, 1.0), 4);
        assert_eq!(cam.physical_tile_zoom(0, 18, 2.0, 1.0), 5);
        assert_eq!(cam.physical_tile_zoom(0, 18, 2.0, 2.0), 6);
        assert_eq!(cam.physical_tile_zoom(0, 18, 2.0, 0.5), 4);
        assert_eq!(cam.physical_tile_zoom(0, 18, 2.0, 0.25), 3);
        assert_eq!(cam.physical_tile_zoom(0, 16, 4.0, 4.0), 8);
        let high_cam = Camera2d { zoom: 16.5, ..cam };
        assert_eq!(high_cam.physical_tile_zoom(0, 16, 2.0, 2.0), 16);

        // At Retina DPR 2.0 on 1920x1080, zoom=4.0 loads crisp z=5 tiles with zero seams and no +0.5 overlap.
        let (z, tiles) = cam.visible_tiles_hidpi(board, 0, 16, 2.0, 1.0);
        assert_eq!(z, 5);
        assert!(!tiles.is_empty() && tiles.len() <= proj::MAX_VISIBLE_TILES);
        for &(tx, ty, r) in &tiles {
            for edge in [r.left(), r.top(), r.right(), r.bottom()] {
                let phys = edge * 2.0;
                assert!(
                    (phys - phys.round()).abs() < 1e-4,
                    "tile ({tx},{ty}) edge {edge} not snapped to DPR 2.0 physical px"
                );
            }
            // Verify horizontal neighbor shares exact boundary (no gap, no +0.5 overlap).
            if let Some(&(_, _, right_neighbor)) =
                tiles.iter().find(|&&(nx, ny, _)| ny == ty && nx == tx + 1)
                && right_neighbor.left() > r.left()
            {
                assert!(
                    (r.right() - right_neighbor.left()).abs() < 1e-4,
                    "seam/overlap between tile {tx} right={} and {} left={}",
                    r.right(),
                    tx + 1,
                    right_neighbor.left()
                );
            }
        }

        // Extreme DPR + resolution_scale steps zoom down instead of truncating viewport rows.
        let (capped_z, capped_tiles) = cam.visible_tiles_hidpi(board, 0, 18, 3.0, 2.0);
        assert!(
            capped_z < 7,
            "expected zoom step-down from extreme scale, got {capped_z}"
        );
        assert!(capped_tiles.len() <= proj::MAX_VISIBLE_TILES);
        let min_y = capped_tiles
            .iter()
            .map(|t| t.2.top())
            .fold(f32::INFINITY, f32::min);
        let max_y = capped_tiles
            .iter()
            .map(|t| t.2.bottom())
            .fold(f32::NEG_INFINITY, f32::max);
        assert!(
            min_y <= board.top() + 1.0 && max_y >= board.bottom() - 1.0,
            "stepped-down tiles must cover full viewport vertically: [{min_y}, {max_y}]"
        );

        // fit_world_relief stays safe even if max_zoom < min_zoom.
        let safe_wr = Camera2d::fit_world_relief(board, 2.0, 1.0);
        assert!(safe_wr.zoom.is_finite());

        // Mapbox @2x URL preference + cache key separation + upstream LOD caps.
        let mut mb_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-darkblue"));
        assert_eq!(tiles::upstream_max_zoom(&mb_cfg), 16);
        let sat_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-satellite"));
        assert_eq!(tiles::upstream_max_zoom(&sat_cfg), 18);
        mb_cfg.imagery_protocol = ImageryProtocol::MapboxMvt;
        mb_cfg.mapbox_access_token = "tok".to_owned();
        let url_1x = tiles::expand_tile_url_hidpi(&mb_cfg, 5, 10, 12, 1.0);
        let url_2x = tiles::expand_tile_url_hidpi(&mb_cfg, 5, 10, 12, 2.0);
        assert!(!url_1x.contains("%402x"));
        assert!(url_2x.contains("%402x"));
        assert_ne!(
            tiles::tile_cache_key_hidpi(&mb_cfg, 5, 10, 12, 1.0),
            tiles::tile_cache_key_hidpi(&mb_cfg, 5, 10, 12, 2.0)
        );
    }

    #[test]
    fn loads_real_basemap_vectors_and_labels_with_zoom_tiers_halo_and_idle_cleanup() {
        let geo_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo");
        let vec_json = std::fs::read_to_string(geo_dir.join("basemap-vectors.json"))
            .expect("read basemap-vectors.json");
        let lbl_json = std::fs::read_to_string(geo_dir.join("basemap-labels.json"))
            .expect("read basemap-labels.json");

        assert!(basemap::max_place_sr_for_zoom(1.5) < basemap::max_place_sr_for_zoom(6.0));
        assert!(basemap::max_marine_sr_for_zoom(2.0) < basemap::max_marine_sr_for_zoom(6.0));
        assert!(basemap::max_road_sr_for_zoom(3.0).is_none());
        assert!(basemap::max_road_sr_for_zoom(5.5).is_some());
        assert!(basemap::max_river_sr_for_zoom(1.5).is_none());
        assert!(basemap::max_river_sr_for_zoom(6.0).is_some());

        let mut rt = Map2dRuntime::new();
        let vec_count = rt
            .register_geojson("basemap-vectors", &vec_json)
            .expect("parse vectors");
        let lbl_count = rt
            .register_geojson("basemap-labels", &lbl_json)
            .expect("parse labels");
        assert!(
            vec_count > 5000,
            "expected full vector pack, got {vec_count}"
        );
        assert!(
            lbl_count > 2000,
            "expected full label pack, got {lbl_count}"
        );
        assert!(rt.has_geojson("basemap-vectors"));
        assert!(rt.has_geojson("basemap-labels"));

        let gis_layer = LayerNode {
            id: "gis-rich".into(),
            name: "黑金地图".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-blackgold".into()),
            center: [0.0, 0.0, 0.0],
            size: [1920.0, 1080.0, 1.0],
            color: [0.78, 0.62, 0.24],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(
                    serde_json::json!({
                        "__whaleMap2d": {
                            "theme": "blackgold",
                            "zoom": 5.5,
                            "center": [114.0, 26.0],
                            "renderResolution": 1.0,
                            "windFieldEnabled": true
                        }
                    })
                    .to_string(),
                ),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0));
        let mut raw_input = egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        };
        raw_input
            .viewports
            .entry(egui::ViewportId::ROOT)
            .or_default()
            .native_pixels_per_point = Some(2.0);
        ctx.begin_pass(raw_input);
        rt.begin_frame();
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &gis_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        rt.end_frame();
        let text_shapes = out
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Text(_)))
            .count();
        let path_shapes = out
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Path(_)))
            .count();
        out.textures_delta.clear();
        assert!(
            text_shapes >= 4,
            "expected 4-way halo text shapes from basemap labels, got {text_shapes}"
        );
        assert!(
            path_shapes > 10,
            "expected vector detail + glow/bevel paths, got {path_shapes}"
        );
        assert!(
            rt.has_active_animation(),
            "windFieldEnabled layer must animate while visible"
        );

        // Second frame with the animated map hidden/removed must clear stale overlay_animating.
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        rt.begin_frame();
        let mut out2 = ctx.end_pass();
        rt.end_frame();
        out2.textures_delta.clear();
        assert!(
            !rt.has_active_animation(),
            "stale overlay_animating must clear once animated layer stops being painted"
        );

        // Regression guard: MapTheme must deserialize TS slugs (`blackgold`, `darkblue`, etc.)
        // as well as kebab aliases so `renderResolution`, `windFieldEnabled`, etc. are never dropped.
        for (slug, expected) in [
            ("satellite", MapTheme::Satellite),
            ("basic", MapTheme::Basic),
            ("blackgold", MapTheme::BlackGold),
            ("black-gold", MapTheme::BlackGold),
            ("blueblack", MapTheme::BlueBlack),
            ("grassgreen", MapTheme::GrassGreen),
            ("lightblue", MapTheme::LightBlue),
            ("darkblue", MapTheme::DarkBlue),
            ("dark-blue", MapTheme::DarkBlue),
        ] {
            let wc = WidgetConfig {
                content: Some(
                    serde_json::json!({
                        "__whaleMap2d": { "theme": slug, "renderResolution": 1.5, "windFieldEnabled": true }
                    })
                    .to_string(),
                ),
                ..WidgetConfig::default()
            };
            let parsed = WhaleMap2dConfig::from_widget_config(None, &wc);
            assert_eq!(parsed.theme, expected, "theme slug {slug}");
            assert!(
                (parsed.render_resolution - 1.5).abs() < 1e-4,
                "renderResolution dropped for {slug}"
            );
            assert!(
                parsed.wind_field_enabled,
                "windFieldEnabled dropped for {slug}"
            );
        }
    }

    #[test]
    fn basemap_request_queued_lazily_only_for_non_outline_visible_basemap() {
        let mut rt = Map2dRuntime::new();
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 600.0));
        let outline_layer = LayerNode {
            id: "cn-outline".into(),
            name: "中国地图".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-china".into()),
            center: [0.0, 0.0, 0.0],
            size: [800.0, 600.0, 1.0],
            color: [0.15, 0.53, 0.92],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &outline_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let outline_reqs = rt.drain_geo_requests();
        assert!(
            !outline_reqs.iter().any(|r| r.contains("basemap")),
            "outline maps should not lazily download basemap-vectors/labels: {outline_reqs:?}"
        );

        let mut gis_hidden_base = outline_layer.clone();
        gis_hidden_base.id = "gis-no-base".into();
        gis_hidden_base.preset_id = Some("map-gis-darkblue".into());
        gis_hidden_base.widget_config.content = Some(
            serde_json::json!({ "__whaleMap2d": { "hiddenGroups": ["basemap"] } }).to_string(),
        );
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &gis_hidden_base,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out2 = ctx.end_pass();
        out2.textures_delta.clear();
        let hidden_reqs = rt.drain_geo_requests();
        assert!(
            hidden_reqs.is_empty(),
            "hidden basemap must not request vector/label packs"
        );

        let mut gis_vis = gis_hidden_base;
        gis_vis.id = "gis-vis".into();
        gis_vis.widget_config.content = None;
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &gis_vis,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out3 = ctx.end_pass();
        out3.textures_delta.clear();
        let gis_reqs = rt.drain_geo_requests();
        assert!(gis_reqs.iter().any(|r| r == "basemap-vectors"));
        assert!(gis_reqs.iter().any(|r| r == "basemap-labels"));
    }

    #[test]
    fn round5_review_fixes_tile_upgrade_plate_carree_theme_alpha_and_outline_pass_order() {
        // 1. Retina 1920x1080 at zoom=3.8 keeps z=5 (18x11=198 <= MAX_VISIBLE_TILES=224).
        let board = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0));
        let cam_38 = Camera2d {
            lon: 104.2,
            lat: 35.8,
            zoom: 3.8,
            projection: ProjectionMode::WebMercator,
        };
        let (z_38, tiles_38) = cam_38.visible_tiles_hidpi(board, 0, 16, 2.0, 1.0);
        assert_eq!(
            z_38, 5,
            "expected Retina 1920x1080 zoom=3.8 to retain z=5 instead of dropping to z=4"
        );
        assert!(tiles_38.len() <= proj::MAX_VISIBLE_TILES);

        // 2. PlateCarree visible_tiles_hidpi honors y_scale=0.5 (vertical span covers true 2:1 world).
        let pc_cam = Camera2d {
            lon: 0.0,
            lat: 0.0,
            zoom: 2.0,
            projection: ProjectionMode::PlateCarree,
        };
        let (pc_z, pc_tiles) = pc_cam.visible_tiles_hidpi(
            Rect::from_min_size(Pos2::ZERO, egui::vec2(1024.0, 512.0)),
            0,
            8,
            1.0,
            1.0,
        );
        assert_eq!(pc_z, 2);
        let top_tile_h = pc_tiles[0].2.height();
        let top_tile_w = pc_tiles[0].2.width();
        assert!(
            (top_tile_h - top_tile_w * 0.5).abs() < 1.5,
            "PlateCarree tile height ({top_tile_h}) must be half its width ({top_tile_w})"
        );

        // 3. `{r}` custom template prefers 2x tiles on Retina, and stale 1x cached tile upgrades to @2x.
        let mut custom_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-darkblue"));
        custom_cfg.imagery_protocol = ImageryProtocol::UrlTemplate;
        custom_cfg.custom_service_url = "https://cdn.example/{z}/{x}/{y}{r}.png".to_owned();
        assert!(tiles::prefers_2x_raster_tiles(&custom_cfg, 2.0));
        assert!(!tiles::prefers_2x_raster_tiles(&custom_cfg, 1.0));

        let mut mb_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-darkblue"));
        mb_cfg.imagery_protocol = ImageryProtocol::MapboxMvt;
        mb_cfg.mapbox_access_token = "tok".to_owned();
        let small = Rect::from_min_size(Pos2::ZERO, egui::vec2(256.0, 256.0));
        let cam_mb = Camera2d {
            lon: 104.2,
            lat: 35.8,
            zoom: 5.0,
            projection: ProjectionMode::WebMercator,
        };
        let (z_1x, ts_1x) = cam_mb.visible_tiles_hidpi(small, 0, 18, 1.0, 1.0);
        let (tx0, ty0, _) = ts_1x[0];
        let key_1x = tiles::tile_cache_key_hidpi(&mb_cfg, z_1x, tx0, ty0, 1.0);
        let key_2x = tiles::tile_cache_key_hidpi(&mb_cfg, z_1x, tx0, ty0, 2.0);
        assert_ne!(key_1x, key_2x);
        let mut cache = TileLruCache::default();
        cache.record_loaded(z_1x, tx0, ty0, key_1x.clone());
        let mut textures = FxHashMap::default();
        textures.insert(
            key_1x.clone(),
            (egui::TextureId::Managed(1), [256.0, 256.0]),
        );
        let mut reqs = Vec::new();
        let mut heat = heatmap::HeatmapCache::default();
        let mut wind = wind_field::WindFieldState::default();
        let mut noop_icons = |_: &str| {};
        let ctx_hi = egui::Context::default();
        let mut raw_hi = egui::RawInput {
            screen_rect: Some(small),
            ..Default::default()
        };
        raw_hi
            .viewports
            .entry(egui::ViewportId::ROOT)
            .or_default()
            .native_pixels_per_point = Some(2.0);
        ctx_hi.begin_pass(raw_hi);
        let painter_hi = ctx_hi.layer_painter(egui::LayerId::background());
        paint_gis::paint_gis_map(
            &painter_hi,
            small,
            cam_mb,
            &mb_cfg,
            "mb",
            &mut cache,
            &mut reqs,
            &mut heat,
            &mut wind,
            &textures,
            None,
            &mut noop_icons,
            None,
            None,
            None,
            None,
            None,
            None,
            0.0,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
            None,
        );
        let mut out_hi = ctx_hi.end_pass();
        out_hi.textures_delta.clear();
        assert!(
            reqs.iter()
                .any(|r| r.key == key_2x && r.url.contains("%402x")),
            "stale 1x tile must trigger @2x upgrade request on DPR 2.0, got {reqs:?}"
        );

        // 4. All 7 theme palettes must contain only valid premultiplied Color32 values (r,g,b <= a).
        for theme in [
            MapTheme::Satellite,
            MapTheme::Basic,
            MapTheme::BlackGold,
            MapTheme::BlueBlack,
            MapTheme::GrassGreen,
            MapTheme::LightBlue,
            MapTheme::DarkBlue,
        ] {
            let p = theme::ThemePalette::for_theme(theme);
            for (field, c) in [
                ("ocean", p.ocean),
                ("land", p.land),
                ("grid", p.grid),
                ("outer_glow", p.outer_glow),
                ("outer_border", p.outer_border),
                ("inner_border", p.inner_border),
                ("hover_fill", p.hover_fill),
                ("selected_fill", p.selected_fill),
                ("label_text", p.label_text),
                ("label_shadow", p.label_shadow),
                ("mask_dim", p.mask_dim),
                ("scale_bg", p.scale_bg),
                ("scale_border", p.scale_border),
                ("scale_fg", p.scale_fg),
                ("default_marker", p.default_marker),
                ("back_btn_bg", p.back_btn_bg),
            ] {
                assert!(
                    c.r() <= c.a() && c.g() <= c.a() && c.b() <= c.a(),
                    "invalid premultiplied Color32 in {theme:?}.{field}: {c:?}"
                );
            }
        }

        // 5. Marine zoom tier shows Bohai / Taiwan Strait (sr=4) at default China 1920x1080 zoom (~5.01).
        assert!(basemap::max_marine_sr_for_zoom(5.01) >= 4);

        // 6. Outline map renders all polygon fills before border/glow paths and does not smear
        //    internal province borders with 3-layer glow strokes.
        let adj_geo = GeoCollection::parse_json(r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "name": "甲省", "adcode": 110000 },
                    "geometry": { "type": "Polygon", "coordinates": [[[100,30],[105,30],[105,35],[100,35],[100,30]]] }
                },
                {
                    "type": "Feature",
                    "properties": { "name": "乙省", "adcode": 120000 },
                    "geometry": { "type": "Polygon", "coordinates": [[[105,30],[110,30],[110,35],[105,35],[105,30]]] }
                }
            ]
        }"#).expect("adjacent polygons");
        let cn_cfg = WhaleMap2dConfig::for_preset(Some("map-china"));
        let ctx_ol = egui::Context::default();
        let rect_ol = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let cam_ol = Camera2d::fit_bounds(
            adj_geo.bounds.expect("bounds"),
            rect_ol,
            20.0,
            ProjectionMode::WebMercator,
            1.0,
            12.0,
        );
        ctx_ol.begin_pass(egui::RawInput {
            screen_rect: Some(rect_ol),
            ..Default::default()
        });
        let painter_ol = ctx_ol.layer_painter(egui::LayerId::background());
        let mut heat_ol = heatmap::HeatmapCache::default();
        paint_outline::paint_outline_map(
            &painter_ol,
            rect_ol,
            cam_ol,
            &cn_cfg,
            "ol-order",
            &mut heat_ol,
            &FxHashMap::default(),
            &mut noop_icons,
            Some(&adj_geo),
            0.0,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
        );
        let mut out_ol = ctx_ol.end_pass();
        let last_mesh_idx = out_ol
            .shapes
            .iter()
            .rposition(|s| matches!(s.shape, egui::Shape::Mesh(_)))
            .expect("meshes");
        let first_path_idx = out_ol
            .shapes
            .iter()
            .position(|s| matches!(s.shape, egui::Shape::Path(_)))
            .expect("paths");
        assert!(
            last_mesh_idx < first_path_idx,
            "all outline fills must precede border/glow paths ({last_mesh_idx} vs {first_path_idx})"
        );
        // Closed thick glow paths must NOT exist when outer_edges splits shared interior edges.
        let closed_wide_paths = out_ol
            .shapes
            .iter()
            .filter(|s| match &s.shape {
                egui::Shape::Path(p) => p.closed && p.stroke.width >= 2.0,
                _ => false,
            })
            .count();
        assert_eq!(
            closed_wide_paths, 0,
            "glow must follow open outer frontier runs, not internal closed province rings"
        );
        out_ol.textures_delta.clear();
    }

    #[test]
    fn round6_china_geojson_skips_jd_in_outline_and_eliminates_miter_spikes() {
        fn assert_no_tessellated_miter_spikes(
            ctx: &egui::Context,
            shapes: Vec<egui::epaint::ClippedShape>,
            label: &str,
        ) {
            for clipped in shapes {
                let raw_path_info = match &clipped.shape {
                    egui::Shape::Path(p) => {
                        let mut min_x = f32::INFINITY;
                        let mut min_y = f32::INFINITY;
                        let mut max_x = f32::NEG_INFINITY;
                        let mut max_y = f32::NEG_INFINITY;
                        for pt in &p.points {
                            min_x = min_x.min(pt.x);
                            min_y = min_y.min(pt.y);
                            max_x = max_x.max(pt.x);
                            max_y = max_y.max(pt.y);
                        }
                        Some((min_x, min_y, max_x, max_y, p.stroke.width))
                    }
                    _ => None,
                };
                if let Some((min_x, min_y, max_x, max_y, stroke_w)) = raw_path_info {
                    let allowed_pad = stroke_w * 2.5 + 3.0;
                    let prims = ctx.tessellate(vec![clipped], 1.0);
                    for prim in prims {
                        if let egui::epaint::Primitive::Mesh(mesh) = prim.primitive {
                            for v in &mesh.vertices {
                                assert!(
                                    v.pos.x.is_finite() && v.pos.y.is_finite(),
                                    "{label}: non-finite vertex {:?} in tessellated path",
                                    v.pos
                                );
                                assert!(
                                    v.pos.x >= min_x - allowed_pad
                                        && v.pos.x <= max_x + allowed_pad
                                        && v.pos.y >= min_y - allowed_pad
                                        && v.pos.y <= max_y + allowed_pad,
                                    "{label}: miter spike detected! vertex {:?} outside path bbox [{min_x},{min_y}]..[{max_x},{max_y}] + pad {allowed_pad} (stroke_w={stroke_w})",
                                    v.pos
                                );
                            }
                        }
                    }
                }
            }
        }

        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo/china-provinces.geojson");
        let raw = std::fs::read_to_string(&path).expect("read china geojson");
        let full_geo = GeoCollection::parse_json(&raw).expect("parse china geojson");
        assert!(
            full_geo
                .features
                .iter()
                .any(|f| f.adcode.as_deref() == Some("100000_JD")),
            "real china-provinces.geojson must contain 100000_JD for this regression test"
        );
        let mut stripped_geo = full_geo.clone();
        stripped_geo
            .features
            .retain(|f| f.adcode.as_deref() != Some("100000_JD"));
        let china_bounds = full_geo.bounds.expect("china bounds");

        // Verify direct hit-testing never selects `100000_JD` in outline mode.
        let jd_feat = full_geo
            .features
            .iter()
            .find(|f| f.adcode.as_deref() == Some("100000_JD"))
            .expect("jd feature");
        let jd_poly = &jd_feat.polygons[0];
        let jd_sample = [
            (jd_poly.outer[0][0] + jd_poly.outer[1][0] + jd_poly.outer[12][0]) / 3.0,
            (jd_poly.outer[0][1] + jd_poly.outer[1][1] + jd_poly.outer[12][1]) / 3.0,
        ];

        for (rect, show_shadow, selected) in [
            (
                Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0)),
                false,
                None,
            ),
            (
                Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0)),
                false,
                None,
            ),
            (
                Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0)),
                true,
                None,
            ),
            (
                Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0)),
                false,
                Some("210000".to_owned()),
            ),
            (
                Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0)),
                false,
                Some("460000".to_owned()),
            ),
        ] {
            let mut cfg = WhaleMap2dConfig::for_preset(Some("map-china"));
            cfg.outline.show_shadow = show_shadow;
            let cam = Camera2d::fit_bounds(
                china_bounds,
                rect,
                18.0,
                ProjectionMode::WebMercator,
                1.0,
                14.0,
            );
            let jd_screen = cam.project(rect, jd_sample[0], jd_sample[1]);

            let run_outline = |geo: &GeoCollection| {
                let mut noop_icons = |_: &str| {};
                let ctx = egui::Context::default();
                let mut heat = heatmap::HeatmapCache::default();
                let mut hov = None;
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                let painter = ctx.layer_painter(egui::LayerId::background());
                paint_outline::paint_outline_map(
                    &painter,
                    rect,
                    cam,
                    &cfg,
                    "cn-r6",
                    &mut heat,
                    &FxHashMap::default(),
                    &mut noop_icons,
                    Some(geo),
                    0.0,
                    Some(jd_screen),
                    false,
                    &mut hov,
                    &selected,
                    &mut None,
                    &None,
                    &mut None,
                    &None,
                    false,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                (ctx, out.shapes, hov)
            };

            let (ctx_full, shapes_full, hov_full) = run_outline(&full_geo);
            let (_ctx_strip, shapes_strip, _hov_strip) = run_outline(&stripped_geo);
            assert_ne!(
                hov_full.as_deref(),
                Some("100000_JD"),
                "outline hit-test must ignore 100000_JD"
            );
            assert_eq!(
                shapes_full.len(),
                shapes_strip.len(),
                "100000_JD must emit zero shapes in paint_outline_map (rect={rect:?}, shadow={show_shadow}, sel={selected:?})"
            );

            // Verify every tessellated outline map-body stroke vertex (excluding the bottom-right
            // South China Sea inset box) stays cleanly above the extreme `100000_JD` bottom.
            let jd_bottom_y = cam.project(rect, 111.79, 3.40).y;
            let inset_rect = Rect::from_min_size(
                egui::pos2(
                    rect.right() - (rect.width() * 0.088).clamp(52.0, 96.0) - 12.0,
                    rect.bottom() - (rect.width() * 0.088).clamp(52.0, 96.0) * 1.48 - 12.0,
                ),
                egui::vec2(
                    (rect.width() * 0.088).clamp(52.0, 96.0),
                    (rect.width() * 0.088).clamp(52.0, 96.0) * 1.48,
                ),
            );
            let mut max_tess_y = f32::NEG_INFINITY;
            for cs in &shapes_full {
                match &cs.shape {
                    egui::Shape::Path(_) => {
                        for prim in ctx_full.tessellate(vec![cs.clone()], 1.0) {
                            if let egui::epaint::Primitive::Mesh(mesh) = prim.primitive {
                                for v in &mesh.vertices {
                                    max_tess_y = max_tess_y.max(v.pos.y);
                                }
                            }
                        }
                    }
                    egui::Shape::LineSegment { points, .. } => {
                        for pt in points {
                            if !inset_rect.expand(1.0).contains(*pt) {
                                max_tess_y = max_tess_y.max(pt.y);
                            }
                        }
                    }
                    _ => {}
                }
            }
            assert!(
                max_tess_y < jd_bottom_y - 10.0,
                "tessellated outline stroke geometry ({max_tess_y}) must stay cleanly above extreme South China Sea 100000_JD bottom ({jd_bottom_y}) on {rect:?}"
            );

            assert_no_tessellated_miter_spikes(
                &ctx_full,
                shapes_full,
                &format!("outline {rect:?} shadow={show_shadow} sel={selected:?}"),
            );
        }

        // Also verify dashed and dotted border styles emit zero shapes for 100000_JD.
        for border_style in ["dashed", "dotted"] {
            let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
            let cam = Camera2d::fit_bounds(
                china_bounds,
                rect,
                18.0,
                ProjectionMode::WebMercator,
                1.0,
                14.0,
            );
            let mut cfg = WhaleMap2dConfig::for_preset(Some("map-china"));
            cfg.outline.border_style = border_style.to_owned();
            let count_outline_shapes = |geo: &GeoCollection| {
                let mut noop_icons = |_: &str| {};
                let ctx = egui::Context::default();
                let mut heat = heatmap::HeatmapCache::default();
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                let painter = ctx.layer_painter(egui::LayerId::background());
                paint_outline::paint_outline_map(
                    &painter,
                    rect,
                    cam,
                    &cfg,
                    "cn-r6-style",
                    &mut heat,
                    &FxHashMap::default(),
                    &mut noop_icons,
                    Some(geo),
                    0.0,
                    None,
                    false,
                    &mut None,
                    &None,
                    &mut None,
                    &None,
                    &mut None,
                    &None,
                    false,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                out.shapes.len()
            };
            assert_eq!(
                count_outline_shapes(&full_geo),
                count_outline_shapes(&stripped_geo),
                "100000_JD must emit zero shapes for border_style={border_style}"
            );
        }

        // Verify GIS map (BlackGold + 3D contour sidewalls) renders `100000_JD` strictly as thin
        // `LineSegment` centerline dashes with zero extra `Path` or `Mesh` shapes and zero miter spikes
        // at both national fit zoom and high zoom (z=7.5 over South China Sea).
        let rect_gis = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0));
        let mut gis_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-blackgold"));
        gis_cfg.show_imagery = false;
        gis_cfg.enable_3d_contour = true;
        gis_cfg.show_south_china_sea = false;
        let count_kinds = |shapes: &[egui::epaint::ClippedShape]| {
            let (mut paths, mut meshes, mut segs) = (0usize, 0usize, 0usize);
            for cs in shapes {
                match cs.shape {
                    egui::Shape::Path(_) => paths += 1,
                    egui::Shape::Mesh(_) => meshes += 1,
                    egui::Shape::LineSegment { .. } => segs += 1,
                    _ => {}
                }
            }
            (paths, meshes, segs)
        };
        for cam_gis in [
            Camera2d::fit_bounds(
                china_bounds,
                rect_gis,
                18.0,
                ProjectionMode::WebMercator,
                1.0,
                14.0,
            ),
            Camera2d {
                lon: 113.0,
                lat: 12.0,
                zoom: 7.5,
                projection: ProjectionMode::WebMercator,
            },
        ] {
            let run_gis = |geo: &GeoCollection| {
                let ctx = egui::Context::default();
                let mut cache = TileLruCache::default();
                let mut reqs = Vec::new();
                let mut heat = heatmap::HeatmapCache::default();
                let mut wind = wind_field::WindFieldState::default();
                let mut noop_icons = |_: &str| {};
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect_gis),
                    ..Default::default()
                });
                let painter = ctx.layer_painter(egui::LayerId::background());
                paint_gis::paint_gis_map(
                    &painter,
                    rect_gis,
                    cam_gis,
                    &gis_cfg,
                    "gis-r6",
                    &mut cache,
                    &mut reqs,
                    &mut heat,
                    &mut wind,
                    &FxHashMap::default(),
                    None,
                    &mut noop_icons,
                    Some(geo),
                    Some(geo),
                    None,
                    None,
                    None,
                    None,
                    0.0,
                    None,
                    false,
                    &mut None,
                    &Some("100000_JD".to_owned()),
                    &mut None,
                    &None,
                    &mut None,
                    &None,
                    false,
                    None,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                (ctx, out.shapes)
            };
            let (ctx_gis, gis_full) = run_gis(&full_geo);
            let (_ctx_gis_strip, gis_strip) = run_gis(&stripped_geo);
            let (fp, fm, fs) = count_kinds(&gis_full);
            let (sp, sm, ss) = count_kinds(&gis_strip);
            assert_eq!(
                fp, sp,
                "GIS 100000_JD must emit zero PathShape strokes (zoom={})",
                cam_gis.zoom
            );
            assert_eq!(
                fm, sm,
                "GIS 100000_JD must emit zero Mesh shapes (zoom={})",
                cam_gis.zoom
            );
            let jd_segs = fs.saturating_sub(ss);
            assert!(
                (1..=80).contains(&jd_segs),
                "GIS 100000_JD must emit 1..=80 clean centerline LineSegments across 10 dashes, got {jd_segs} (zoom={})",
                cam_gis.zoom
            );
            assert_no_tessellated_miter_spikes(
                &ctx_gis,
                gis_full,
                &format!("gis-blackgold-3d-z{}", cam_gis.zoom),
            );
        }

        // Verify zero-edge closing-duplicate hairpin regression in `simplify_projected_ring`
        // and `closed_ring_path_safe`.
        let dup_ring = [
            egui::pos2(0.0, 0.0),
            egui::pos2(100.0, 0.0),
            egui::pos2(100.0, 1.0),
            egui::pos2(0.0, 0.0),
        ];
        let dup_ring_wide = [
            egui::pos2(0.0, 0.0),
            egui::pos2(100.0, 0.0),
            egui::pos2(100.0, 2.0),
            egui::pos2(0.0, 0.0),
        ];
        let simplified = paint_gis::simplify_projected_ring(&dup_ring_wide, 1.5);
        assert_eq!(
            simplified.len(),
            3,
            "simplify_projected_ring must drop closing duplicate"
        );
        let safe_shape = paint_gis::closed_ring_path_safe(
            &dup_ring,
            egui::Stroke::new(8.0, egui::Color32::CYAN),
        );
        assert!(
            !safe_shape.closed,
            "closed_ring_path_safe must open a ring whose sharp hairpin sits across a closing duplicate"
        );
        let ctx_dup = egui::Context::default();
        ctx_dup.begin_pass(egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, egui::vec2(200.0, 200.0))),
            ..Default::default()
        });
        ctx_dup
            .layer_painter(egui::LayerId::background())
            .add(egui::Shape::Path(safe_shape));
        let mut out_dup = ctx_dup.end_pass();
        out_dup.textures_delta.clear();
        assert_no_tessellated_miter_spikes(&ctx_dup, out_dup.shapes, "closing-dup-hairpin");

        // Verify real basemap lakes, military arrow, plotting polygon, and measure area tessellate
        // without unbounded miter spikes.
        let bv_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo/basemap-vectors.json");
        let bv_raw = std::fs::read_to_string(&bv_path).expect("read basemap-vectors.json");
        let vectors = basemap::BasemapVectors::parse_json(&bv_raw).expect("parse basemap vectors");
        let ctx_bv = egui::Context::default();
        let rect_bv = Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0));
        let cam_bv = Camera2d {
            lon: 105.0,
            lat: 35.0,
            zoom: 4.5,
            projection: ProjectionMode::WebMercator,
        };
        ctx_bv.begin_pass(egui::RawInput {
            screen_rect: Some(rect_bv),
            ..Default::default()
        });
        let p_bv = ctx_bv.layer_painter(egui::LayerId::background());
        basemap::paint_basemap_vectors(&p_bv, rect_bv, cam_bv, &vectors, MapTheme::DarkBlue, false);
        military::paint_military_plots(
            &p_bv,
            rect_bv,
            cam_bv,
            &[MilitaryPlotItem {
                id: "mp-spike".into(),
                name: "arrow".into(),
                kind: MilitaryPlotKind::AttackArrow,
                points: vec![[110.0, 30.0], [118.0, 35.0]],
                fill_color: None,
                stroke_color: None,
                stroke_width: Some(6.0),
                animate: false,
            }],
            0.0,
        );
        measure::paint_measure(
            &p_bv,
            rect_bv,
            cam_bv,
            &MeasureConfig {
                visible: true,
                mode: MeasureMode::Area,
                points: vec![[100.0, 30.0], [110.0, 30.0], [110.0, 30.2]],
                line_width: 6.0,
                ..MeasureConfig::default()
            },
        );
        let mut plot_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-darkblue"));
        plot_cfg.shapes.push(MapShape {
            id: "poly-spike".into(),
            name: "spike".into(),
            kind: "polygon".into(),
            center: None,
            radius_km: None,
            points: vec![[102.0, 25.0], [108.0, 25.0], [108.0, 25.1]],
            fill_color: None,
            stroke_color: None,
            stroke_width: Some(6.0),
            ..MapShape::default()
        });
        let mut noop_icons = |_: &str| {};
        plotting::paint_plotting_layers(
            &p_bv,
            rect_bv,
            cam_bv,
            &plot_cfg,
            &FxHashMap::default(),
            &mut noop_icons,
            None,
            0.0,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
        );
        let mut out_bv = ctx_bv.end_pass();
        out_bv.textures_delta.clear();
        assert_no_tessellated_miter_spikes(&ctx_bv, out_bv.shapes, "basemap-military-plot-measure");
    }

    #[test]
    fn shanhaibi_1to1_lock_camera_right_click_back_and_satellite_relief_themes() {
        // 1. Satellite relief grading for GrassGreen (emerald-cyan) and BlueBlack (slate-indigo).
        let mut gg = [90u8, 120, 85, 255];
        apply_theme_and_filter_rgba(&mut gg, MapTheme::GrassGreen, &MapFilter::default());
        assert!(
            gg[1] > gg[0] && gg[1] > 80,
            "GrassGreen must grade bright emerald-green: {gg:?}"
        );

        let mut bb = [90u8, 120, 85, 255];
        apply_theme_and_filter_rgba(&mut bb, MapTheme::BlueBlack, &MapFilter::default());
        assert!(
            bb[2] > bb[0],
            "BlueBlack must grade cool steel-indigo: {bb:?}"
        );

        // 2. Default China marker matches ShanHaiBi single `多算科技` marker at Hangzhou.
        let basic_cfg = WhaleMap2dConfig::for_preset(Some("map-gis"));
        assert_eq!(basic_cfg.markers.len(), 1);
        assert_eq!(basic_cfg.markers[0].name, "多算科技");
        assert_eq!(
            basic_cfg.markers[0].icon_url.as_deref(),
            Some("/kits/map2d/icons/marker-default.webp")
        );

        // 3. `lock_camera` prevents pan/zoom and `right_click_back = false` blocks right-click drill-up.
        let mut rt = Map2dRuntime::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 500.0));
        let mut cfg = WhaleMap2dConfig::for_preset(Some("map-gis-grassgreen"));
        cfg.lock_camera = true;
        cfg.right_click_back = false;
        cfg.show_imagery = false;
        let layer = LayerNode {
            id: "gis-lock".to_owned(),
            name: "GIS草绿".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-grassgreen".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [8.0, 1.0, 5.0],
            color: [0.1, 0.4, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(serde_json::json!({ "__whaleMap2d": cfg }).to_string()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        paint_map2d_widget(
            &mut rt,
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();

        let before = rt.camera_json("gis-lock");
        rt.pan_layer("gis-lock", 120.0, -80.0);
        rt.zoom_layer("gis-lock", 2.0, Some(rect.center()));
        assert_eq!(
            rt.camera_json("gis-lock"),
            before,
            "lock_camera must block pan and zoom"
        );

        rt.drill_to("gis-lock", "330000", "浙江省", 1.0);
        assert!(
            !rt.drill_back_on_right_click("gis-lock", 1.5),
            "right_click_back=false must block right-click drill-up"
        );
        assert!(
            rt.drill_back("gis-lock", 1.6),
            "explicit return button / API drill_back must still work"
        );
    }

    #[test]
    fn dissolved_outer_rings_eliminates_interior_mask_triangles_on_china_and_zoom() {
        fn point_in_tri(p: Pos2, a: Pos2, b: Pos2, c: Pos2) -> bool {
            let sign = |p1: Pos2, p2: Pos2, p3: Pos2| {
                (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
            };
            let d1 = sign(p, a, b);
            let d2 = sign(p, b, c);
            let d3 = sign(p, c, a);
            let has_neg = d1 < -1e-3 || d2 < -1e-3 || d3 < -1e-3;
            let has_pos = d1 > 1e-3 || d2 > 1e-3 || d3 > 1e-3;
            !(has_neg && has_pos)
        }

        fn mesh_covers_point(mesh: &egui::Mesh, pt: Pos2) -> bool {
            mesh.indices.as_chunks::<3>().0.iter().any(|&[i0, i1, i2]| {
                let a = mesh.vertices[i0 as usize].pos;
                let b = mesh.vertices[i1 as usize].pos;
                let c = mesh.vertices[i2 as usize].pos;
                point_in_tri(pt, a, b, c)
            })
        }

        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo/china-provinces.geojson");
        let raw = std::fs::read_to_string(&path).expect("read real china-provinces.geojson");
        let geo = GeoCollection::parse_json(&raw).expect("parse china geojson");
        assert!(
            !geo.dissolved_outer_rings.is_empty(),
            "dissolved outer rings must be precomputed"
        );
        // Largest ring should be mainland China (~10k vertices).
        assert!(
            geo.dissolved_outer_rings[0].len() > 5_000,
            "mainland ring expected >5000 vertices, got {}",
            geo.dissolved_outer_rings[0].len()
        );

        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(1024.0, 620.0));
        let hole_rings = geo.mask_hole_rings();

        // 1. Full China overview camera (matches default ShanHaiBi GIS camera).
        let overview_cam = Camera2d {
            lon: 105.95,
            lat: 36.75,
            zoom: 4.65,
            projection: ProjectionMode::WebMercator,
        };
        let mask_overview = build_inverted_mask_mesh(
            rect,
            &hole_rings,
            overview_cam,
            egui::Color32::from_rgba_unmultiplied(6, 26, 28, 178),
        )
        .expect("China overview inverted mask must triangulate");

        for (name, lon, lat) in [
            ("新疆", 85.2, 41.2),
            ("内蒙古", 111.7, 41.8),
            ("甘肃", 100.5, 38.8),
            ("青海", 96.0, 35.7),
            ("西藏", 88.5, 31.5),
            ("四川", 102.7, 30.6),
            ("黑龙江", 127.6, 47.8),
            ("北京", 116.4, 39.9),
            ("浙江", 120.1, 29.3),
            ("广东", 113.3, 23.1),
            ("海南", 109.8, 19.2),
            ("台湾", 121.0, 23.7),
        ] {
            let sp = overview_cam.project(rect, lon, lat);
            assert!(
                !mesh_covers_point(&mask_overview, sp),
                "overview dark mask MUST NOT cover interior China point {name} ({lon}, {lat})"
            );
        }

        for (name, lon, lat) in [
            ("蒙古国", 105.0, 47.5),
            ("哈萨克斯坦", 72.0, 46.0),
            ("太平洋", 132.0, 25.0),
            ("孟加拉湾", 88.0, 19.0),
        ] {
            let sp = overview_cam.project(rect, lon, lat);
            assert!(
                mesh_covers_point(&mask_overview, sp),
                "overview dark mask MUST cover exterior point {name} ({lon}, {lat})"
            );
        }

        // 2. Zoomed-in camera where China extends far outside `rect` (tests expanded `outer_rect`).
        let zoomed_cam = Camera2d {
            lon: 120.15,
            lat: 30.28,
            zoom: 7.5,
            projection: ProjectionMode::WebMercator,
        };
        let mask_zoomed = build_inverted_mask_mesh(
            rect,
            &hole_rings,
            zoomed_cam,
            egui::Color32::from_rgba_unmultiplied(6, 26, 28, 178),
        )
        .expect("Zoomed-in inverted mask must triangulate cleanly even when hole exceeds viewport");
        let hz = zoomed_cam.project(rect, 120.15, 30.28);
        assert!(
            !mesh_covers_point(&mask_zoomed, hz),
            "zoomed-in mask must NOT cover Hangzhou inside China"
        );
        let east_sea = zoomed_cam.project(rect, 124.5, 29.5);
        assert!(
            mesh_covers_point(&mask_zoomed, east_sea),
            "zoomed-in mask MUST cover East China Sea outside China"
        );
    }

    #[test]
    fn drill_trigger_double_vs_single_world_usa_framing_and_custom_geojson() {
        let mut rt = Map2dRuntime::new();
        let zj_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "浙江省", "adcode": 330000, "center": [120.1, 29.2] },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[118.0,27.0],[123.0,27.0],[123.0,31.5],[118.0,31.5],[118.0,27.0]]]
                }
            }]
        }"#;
        rt.register_geojson("china", zj_geo).expect("register");

        let make_layer = |id: &str, preset: &str, wc_json: serde_json::Value| LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some(preset.into()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 400.0, 1.0],
            color: [0.1, 0.4, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(serde_json::json!({ "__whaleMap2d": wc_json }).to_string()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 400.0));
        let gis_double = make_layer(
            "gis-dbl",
            "map-gis",
            serde_json::json!({ "drillEnabled": true, "drillTrigger": "double", "drillDurationMs": 900.0 }),
        );

        // Single click with `drillTrigger: "double"` must select only and NOT drill down.
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget_interactive(
            &mut rt,
            &painter,
            rect,
            &gis_double,
            &FxHashMap::default(),
            0.0,
            Some(rect.center()),
            true,
            false,
            true,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let ev1 = rt.drain_events();
        assert!(ev1.iter().any(
            |e| matches!(e, Map2dEvent::RegionSelected { adcode: Some(c), .. } if c == "330000")
        ));
        assert!(
            !ev1.iter()
                .any(|e| matches!(e, Map2dEvent::DrillChanged { .. })),
            "single-click must not drill in double mode"
        );

        // Double click with `drillTrigger: "double"` MUST drill down and emit CameraChanged when tween finishes.
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget_interactive(
            &mut rt,
            &painter,
            rect,
            &gis_double,
            &FxHashMap::default(),
            0.2,
            Some(rect.center()),
            true,
            true,
            true,
        );
        let mut out2 = ctx.end_pass();
        out2.textures_delta.clear();
        let ev2 = rt.drain_events();
        assert!(
            ev2.iter().any(
                |e| matches!(e, Map2dEvent::DrillChanged { adcode, .. } if adcode == "330000")
            )
        );

        // Advance past 900ms drill duration so tween finishes and emits CameraChanged.
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget_interactive(
            &mut rt,
            &painter,
            rect,
            &gis_double,
            &FxHashMap::default(),
            1.5,
            None,
            false,
            false,
            true,
        );
        let mut out3 = ctx.end_pass();
        out3.textures_delta.clear();
        let ev3 = rt.drain_events();
        assert!(
            ev3.iter()
                .any(|e| matches!(e, Map2dEvent::CameraChanged { .. })),
            "completed tween must emit CameraChanged"
        );

        // Verify Map2dEvent JSON serialization emits camelCase fields (`layerId`, `markerId`, `popupLayerId`).
        let mk_json = Map2dEvent::MarkerClicked {
            layer_id: "m-gis".to_owned(),
            marker_id: "wm-mk-duosuan".to_owned(),
            name: "多算科技".to_owned(),
            popup_layer_id: Some("popup-1".to_owned()),
        }
        .to_json()
        .expect("serialize marker event");
        assert!(mk_json.contains("\"event\":\"markerClicked\""), "{mk_json}");
        assert!(mk_json.contains("\"layerId\":\"m-gis\""), "{mk_json}");
        assert!(
            mk_json.contains("\"markerId\":\"wm-mk-duosuan\""),
            "{mk_json}"
        );
        assert!(
            mk_json.contains("\"popupLayerId\":\"popup-1\""),
            "{mk_json}"
        );

        // World outline map on 640x400 card must frame Canada AND Australia inside rect (`zoom < 1.5`).
        let world_layer = make_layer("w-card", "map-world", serde_json::json!({}));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &world_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out_w = ctx.end_pass();
        out_w.textures_delta.clear();
        let w_cam = rt
            .layers
            .get("w-card")
            .and_then(|s| s.camera)
            .expect("world camera");
        assert!(
            w_cam.zoom < 1.35,
            "world map zoom should fit full globe, got {}",
            w_cam.zoom
        );
        assert!(
            rect.contains(w_cam.project(rect, -106.0, 56.0)),
            "Canada must be visible inside world card"
        );
        assert!(
            rect.contains(w_cam.project(rect, 134.0, -25.0)),
            "Australia must be visible inside world card"
        );

        // USA outline map must frame Alaska AND Texas cleanly inside 600x380 card.
        let usa_rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(600.0, 380.0));
        let usa_layer = make_layer("usa-card", "map-usa", serde_json::json!({}));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(usa_rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            usa_rect,
            &usa_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out_u = ctx.end_pass();
        out_u.textures_delta.clear();
        let u_cam = rt
            .layers
            .get("usa-card")
            .and_then(|s| s.camera)
            .expect("usa camera");
        assert!(
            usa_rect.contains(u_cam.project(usa_rect, -150.0, 63.0)),
            "Alaska must be visible inside USA card"
        );
        assert!(
            usa_rect.contains(u_cam.project(usa_rect, -99.0, 31.0)),
            "Texas must be visible inside USA card"
        );

        // Custom map renders built-in 4-region sample, inline GeoJSON, and preserves case on `url:` requests.
        let custom_url = "https://Example.COM/Areas/CustomMap.geojson";
        let custom_layer = make_layer(
            "cust-1",
            "map-custom",
            serde_json::json!({ "geoJsonUrl": custom_url }),
        );
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &custom_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out_c = ctx.end_pass();
        out_c.textures_delta.clear();
        let reqs = rt.drain_geo_requests();
        assert!(
            reqs.iter().any(|r| r == &format!("url:{custom_url}")),
            "custom geoJsonUrl must queue case-preserved url: request, got {reqs:?}"
        );
    }

    #[test]
    fn round2_gis_themes_no_cyan_override_transparent_outline_and_500ms_defaults() {
        // 1. Default drill duration is 500ms, admin z-index 300, zoom 0..19, drill_padding [150; 4].
        let def = WhaleMap2dConfig::default();
        assert!((def.drill_duration_ms - 500.0).abs() < 1e-6);
        assert_eq!(def.admin_z_index, 300);
        assert!((def.admin_min_zoom - 0.0).abs() < 1e-6);
        assert!((def.admin_max_zoom - 19.0).abs() < 1e-6);
        assert_eq!(def.drill_padding, [150.0, 150.0, 150.0, 150.0]);

        // 2. All outline presets default to transparent_bg = true without conflating map-world with relief.
        for pid in [
            "map-china",
            "map-world",
            "map-usa",
            "map-custom",
            "map-world-1",
            "map-world-2",
        ] {
            let cfg = WhaleMap2dConfig::for_preset(Some(pid));
            assert!(
                cfg.outline.transparent_bg,
                "{pid} must default to transparent_bg=true"
            );
        }
        let world_outline = WhaleMap2dConfig::for_preset(Some("map-world"));
        assert_ne!(
            theme::parse_css_color(
                &world_outline.outline.base_fill_color,
                egui::Color32::TRANSPARENT
            )
            .a(),
            0,
            "map-world must retain opaque polygon fill while having transparent canvas backdrop"
        );
        let world_relief = WhaleMap2dConfig::for_preset(Some("map-world-1"));
        assert_eq!(
            theme::parse_css_color(&world_relief.outline.base_fill_color, egui::Color32::WHITE).a(),
            0,
            "map-world-1 relief overlay must keep alpha=0 base_fill_color"
        );

        // 3. Built-in /api/map2d/geo/china URL on a saved GIS BlackGold map MUST NOT trigger
        //    the cyan custom GeoJSON overlay (`rgb(56, 189, 248)`), and scale bar must NOT be bright white.
        let sample_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "浙江省", "adcode": 330000 },
                "geometry": { "type": "Polygon", "coordinates": [[[118,27],[122,27],[122,31],[118,31],[118,27]]] }
            }]
        }"#;
        let mut rt = Map2dRuntime::new();
        rt.register_geojson("china", sample_geo).expect("china");
        rt.register_geojson("url:/api/map2d/geo/china", sample_geo)
            .expect("url china");

        let make_layer = |id: &str, preset: &str, env: serde_json::Value| LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some(preset.into()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.2, 0.5, 0.9],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(serde_json::json!({ "__whaleMap2d": env }).to_string()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let bg_layer = make_layer(
            "bg-1",
            "map-gis-blackgold",
            serde_json::json!({
                "geoJsonUrl": "/api/map2d/geo/china",
                "outline": { "borderColor": "#4fa0db", "outerGlowColor": "#00abff" }
            }),
        );
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &bg_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out_bg = ctx.end_pass();

        let is_rgb = |c: egui::Color32, r: u8, g: u8, b: u8| c.r() == r && c.g() == g && c.b() == b;
        let mut saw_gold_border = false;
        let mut saw_cyan_overlay = false;
        let mut saw_bright_white_scalebar = false;
        for clipped in &out_bg.shapes {
            match &clipped.shape {
                egui::Shape::Path(p) => {
                    if let egui::epaint::ColorMode::Solid(c) = p.stroke.color {
                        if is_rgb(c, 0xE8, 0xBE, 0x60) {
                            saw_gold_border = true;
                        }
                        if is_rgb(c, 56, 189, 248) || is_rgb(c, 0x4F, 0xA0, 0xDB) {
                            saw_cyan_overlay = true;
                        }
                    }
                }
                egui::Shape::LineSegment { stroke, .. } => {
                    let c = stroke.color;
                    if is_rgb(c, 0xE8, 0xBE, 0x60) {
                        saw_gold_border = true;
                    }
                    if is_rgb(c, 56, 189, 248) || is_rgb(c, 0x4F, 0xA0, 0xDB) {
                        saw_cyan_overlay = true;
                    }
                }
                egui::Shape::Rect(r)
                    if r.rect.bottom() > rect.bottom() - 32.0
                        && r.rect.left() < rect.left() + 40.0
                        && r.fill.r() > 200
                        && r.fill.g() > 200
                        && r.fill.b() > 200 =>
                {
                    saw_bright_white_scalebar = true;
                }
                _ => {}
            }
        }
        assert!(
            saw_gold_border,
            "BlackGold GIS map must draw warm gold border (#E8BE60)"
        );
        assert!(
            !saw_cyan_overlay,
            "BlackGold GIS map must NOT draw cyan #38bdf8 or #4fa0db border overlay"
        );
        assert!(
            !saw_bright_white_scalebar,
            "BlackGold scale bar must NOT be bright white"
        );
        out_bg.textures_delta.clear();

        // 4. China outline map emits ZERO full-rect ocean background fill when transparent_bg=true.
        let cn_layer = make_layer("cn-transparent", "map-china", serde_json::json!({}));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_map2d_widget(
            &mut rt,
            &painter,
            rect,
            &cn_layer,
            &FxHashMap::default(),
            0.0,
            None,
            false,
            true,
        );
        let mut out_cn = ctx.end_pass();
        let has_opaque_bg = out_cn.shapes.iter().any(|s| match &s.shape {
            egui::Shape::Rect(r) => {
                (r.rect.width() - rect.width()).abs() < 1.0
                    && (r.rect.height() - rect.height()).abs() < 1.0
                    && r.fill.a() > 0
            }
            _ => false,
        });
        assert!(
            !has_opaque_bg,
            "map-china must have transparent background by default"
        );
        out_cn.textures_delta.clear();

        // 5. Per-side drill_padding shifts fit_bounds_insets center cleanly.
        let sym = Camera2d::fit_bounds_insets(
            GeoBounds::CHINA,
            Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0)),
            [150.0, 150.0, 150.0, 150.0],
            ProjectionMode::WebMercator,
            1.0,
            14.0,
        );
        let asym = Camera2d::fit_bounds_insets(
            GeoBounds::CHINA,
            Rect::from_min_size(Pos2::ZERO, egui::vec2(1920.0, 1080.0)),
            [150.0, 0.0, 150.0, 150.0],
            ProjectionMode::WebMercator,
            1.0,
            14.0,
        );
        assert!(
            asym.lon < sym.lon,
            "larger left padding than right must shift camera west so bounds appear right"
        );
    }

    fn make_layer(id: &str, preset: &str, env: serde_json::Value) -> LayerNode {
        LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some(preset.into()),
            center: [0.0, 0.0, 0.0],
            size: [1200.0, 720.0, 1.0],
            color: [0.2, 0.4, 0.8],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(serde_json::json!({ "__whaleMap2d": env }).to_string()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn review_fixes_label_theme_scs_inset_admin_popup_and_gis_choropleth() {
        let mut rt = Map2dRuntime::new();
        // Register real China GeoJSON (including `100000_JD` nine-dash line) if present; fall back to synthetic with JD.
        let geo_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200C}/kits/map2d/geo/china-provinces.geojson");
        let geo_json =
            std::fs::read_to_string(&geo_path).expect("china-provinces.geojson must exist");
        rt.register_geojson("china", &geo_json)
            .expect("register china geojson");

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(1200.0, 720.0));
        let bg_palette = ThemePalette::for_theme(MapTheme::BlackGold);

        // 1. BlackGold GIS map with TS default `labelColor: "#cde6ff"` must paint province labels in warm gold
        //    `palette.label_text` (NOT cyan `#cde6ff`), AND frame `100000_JD` dashes inside the SCS inset box.
        let bg_layer = make_layer(
            "bg-review-1",
            "map-gis-blackgold",
            serde_json::json!({
                "theme": "blackgold",
                "adminPopupLayerId": "popup-admin-1",
                "outline": {
                    "labelColor": "#cde6ff",
                    "colorMode": "custom",
                    "ranges": [{ "min": 50, "max": 200, "fillColor": "#ef4444" }],
                    "data": [{ "name": "四川", "adcode": "510000", "value": 120 }]
                }
            }),
        );

        let inset_w = (rect.width() * 0.088).clamp(66.0, 118.0);
        let inset_h = inset_w * 1.44;
        let inset_rect = Rect::from_min_size(
            egui::pos2(
                rect.right() - inset_w - 14.0,
                rect.bottom() - inset_h - 14.0,
            ),
            egui::vec2(inset_w, inset_h),
        );

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        // Click inside Xinjiang (`85.0, 41.5`) to trigger RegionSelected with admin_popup_layer_id.
        let cam_init = Camera2d::fit_bounds(
            rt.geojson_cache
                .get("china")
                .and_then(|g| g.bounds)
                .unwrap_or(GeoBounds::CHINA),
            rect,
            18.0,
            ProjectionMode::WebMercator,
            1.5,
            18.0,
        );
        let xj_pt = cam_init.project(rect, 85.0, 41.5);
        paint_map2d_widget_interactive(
            &mut rt,
            &painter,
            rect,
            &bg_layer,
            &FxHashMap::default(),
            0.0,
            Some(xj_pt),
            true,
            false,
            true,
        );
        let mut out = ctx.end_pass();

        let mut saw_warm_gold_label = false;
        let mut saw_cyan_label = false;
        let mut scs_dash_count = 0usize;
        let mut saw_choropleth_red_mesh = false;
        for clipped in &out.shapes {
            match &clipped.shape {
                egui::Shape::Text(ts) => {
                    let text = ts.galley.text();
                    if (text == "新疆" || text == "西藏" || text == "四川" || text == "青海")
                        && ts.override_text_color.is_none()
                    {
                        for sec in &ts.galley.job.sections {
                            let c = sec.format.color;
                            if c == bg_palette.label_text {
                                saw_warm_gold_label = true;
                            }
                            if c == egui::Color32::from_rgb(0xCD, 0xE6, 0xFF) {
                                saw_cyan_label = true;
                            }
                        }
                    }
                }
                egui::Shape::LineSegment { points, stroke } => {
                    if clipped.clip_rect.intersects(inset_rect)
                        && inset_rect.contains(points[0])
                        && inset_rect.contains(points[1])
                        && stroke.color.r() > 200
                        && stroke.color.g() > 150
                    {
                        scs_dash_count += 1;
                    }
                }
                egui::Shape::Mesh(mesh)
                    if mesh
                        .vertices
                        .iter()
                        .any(|v| v.color.r() > 100 && v.color.g() < 60 && v.color.b() < 60) =>
                {
                    saw_choropleth_red_mesh = true;
                }
                _ => {}
            }
        }
        out.textures_delta.clear();
        assert!(
            saw_warm_gold_label,
            "BlackGold province labels must use warm gold palette.label_text"
        );
        assert!(
            !saw_cyan_label,
            "BlackGold province labels must NOT render in cyan #cde6ff"
        );
        assert!(
            scs_dash_count >= 5,
            "SCS inset must frame 100000_JD dashes inside inset (got {scs_dash_count})"
        );
        assert!(
            saw_choropleth_red_mesh,
            "GIS map must render custom 数据样式 choropleth fill"
        );

        // 2. Clicking a province emits `RegionSelected` carrying `popupLayerId` from `adminPopupLayerId`.
        let events = rt.drain_events();
        let region_ev = events
            .iter()
            .find(|e| matches!(e, Map2dEvent::RegionSelected { .. }));
        assert!(
            region_ev.is_some(),
            "expected RegionSelected event on click"
        );
        let ev_json = region_ev
            .unwrap()
            .to_json()
            .expect("serialize RegionSelected");
        assert!(
            ev_json.contains("\"popupLayerId\":\"popup-admin-1\""),
            "RegionSelected JSON must include camelCase popupLayerId, got: {ev_json}"
        );
    }

    #[test]
    fn worker_binary_geo_and_basemap_registration_matches_json_path() {
        let kits_geo = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend\u{200c}/kits/map2d/geo");
        let china_path = kits_geo.join("china-provinces.geojson");
        let vectors_path = kits_geo.join("basemap-vectors.json");
        let labels_path = kits_geo.join("basemap-labels.json");
        if !china_path.is_file() || !vectors_path.is_file() || !labels_path.is_file() {
            return;
        }
        let china_json = std::fs::read_to_string(&china_path).expect("read china geojson");
        let vectors_json = std::fs::read_to_string(&vectors_path).expect("read basemap vectors");
        let labels_json = std::fs::read_to_string(&labels_path).expect("read basemap labels");

        let china_bin =
            digitaltwin_map2d_gis_worker::decode_geo_asset_to_binary("china", &china_json)
                .expect("worker encode china DTG1");
        let vectors_bin = digitaltwin_map2d_gis_worker::decode_geo_asset_to_binary(
            "basemap-vectors",
            &vectors_json,
        )
        .expect("worker encode basemap-vectors DTV1");
        let labels_bin = digitaltwin_map2d_gis_worker::decode_geo_asset_to_binary(
            "basemap-labels",
            &labels_json,
        )
        .expect("worker encode basemap-labels DTL1");

        let mut rt_json = Map2dRuntime::new();
        let mut rt_bin = Map2dRuntime::new();
        // Set up pending_fit_scope on both runtimes to verify auto-fit tween triggers identically.
        for rt in [&mut rt_json, &mut rt_bin] {
            let st = rt.layers.entry("layer-fit".to_owned()).or_default();
            st.last_rect = Some(Rect::from_min_size(Pos2::ZERO, egui::vec2(1280.0, 720.0)));
            st.pending_fit_scope = Some("china".to_owned());
        }

        let c_json = rt_json
            .register_geojson("china", &china_json)
            .expect("json china");
        let c_bin = rt_bin
            .register_geo_binary("china", &china_bin)
            .expect("bin china");
        assert_eq!(c_json, c_bin);
        assert_eq!(
            rt_json.geojson_cache.get("china").and_then(|g| g.bounds),
            rt_bin.geojson_cache.get("china").and_then(|g| g.bounds),
        );
        assert_eq!(
            rt_json
                .geojson_cache
                .get("china")
                .map(|g| g.dissolved_outer_rings.len()),
            rt_bin
                .geojson_cache
                .get("china")
                .map(|g| g.dissolved_outer_rings.len()),
        );
        // Hit-test parity on Zhejiang (Hangzhou)
        let hit_j = rt_json
            .geojson_cache
            .get("china")
            .and_then(|g| g.hit_test(120.15, 30.28))
            .map(|f| f.name.clone());
        let hit_b = rt_bin
            .geojson_cache
            .get("china")
            .and_then(|g| g.hit_test(120.15, 30.28))
            .map(|f| f.name.clone());
        assert_eq!(hit_j, hit_b);
        assert!(
            rt_bin
                .layers
                .get("layer-fit")
                .and_then(|s| s.tween)
                .is_some()
        );

        let v_json = rt_json
            .register_geojson("basemap-vectors", &vectors_json)
            .expect("json vectors");
        let v_bin = rt_bin
            .register_geo_binary("basemap-vectors", &vectors_bin)
            .expect("bin vectors");
        assert_eq!(v_json, v_bin);

        let l_json = rt_json
            .register_geojson("basemap-labels", &labels_json)
            .expect("json labels");
        let l_bin = rt_bin
            .register_geo_binary("basemap-labels", &labels_bin)
            .expect("bin labels");
        assert_eq!(l_json, l_bin);

        // Corrupt binary must fail gracefully without panicking.
        assert!(rt_bin.register_geo_binary("china", b"INVALID").is_err());
    }

    #[test]
    fn outline_china_map_drills_three_levels_and_tracks_back_button_rect() {
        let china_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "浙江省", "adcode": 330000, "center": [120.2, 29.2] },
                "geometry": { "type": "Polygon", "coordinates": [[[118.0, 27.0], [123.0, 27.0], [123.0, 31.5], [118.0, 31.5], [118.0, 27.0]]] }
            }]
        }"#;
        // City GeoJSON intentionally omits `properties.adcode` to mirror backend province packs.
        let zj_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "杭州市" },
                "geometry": { "type": "Polygon", "coordinates": [[[118.5, 29.2], [121.0, 29.2], [121.0, 30.8], [118.5, 30.8], [118.5, 29.2]]] }
            }]
        }"#;
        let hz_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "西湖区", "adcode": 330106 },
                "geometry": { "type": "Polygon", "coordinates": [[[120.0, 30.1], [120.3, 30.1], [120.3, 30.4], [120.0, 30.4], [120.0, 30.1]]] }
            }]
        }"#;

        let mut rt = Map2dRuntime::new();
        rt.register_geojson("china", china_geo)
            .expect("register china");
        rt.register_geojson("330000", zj_geo)
            .expect("register 330000");
        rt.register_geojson("330100", hz_geo)
            .expect("register 330100");
        let layer = make_layer("cn-drill", "map-china", serde_json::json!({}));
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 500.0));
        let ctx = egui::Context::default();
        let textures = FxHashMap::default();

        let paint_at =
            |rt: &mut Map2dRuntime, t: f64, ptr: Option<Pos2>, clicked: bool, dbl: bool| {
                let mut out = None;
                let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
                    let p = ui.painter();
                    paint_map2d_widget_interactive(
                        rt, p, rect, &layer, &textures, t, ptr, clicked, dbl, true,
                    );
                    out = rt.layers.get("cn-drill").and_then(|s| s.last_back_rect);
                });
                full.textures_delta.clear();
                out
            };

        // Frame 0 initializes camera fitted to China bounds; no back button at root.
        assert!(paint_at(&mut rt, 0.0, None, false, false).is_none());
        let zj_pt = rt.layers["cn-drill"]
            .camera
            .unwrap()
            .project(rect, 120.2, 29.5);
        let back_rect = paint_at(&mut rt, 0.1, Some(zj_pt), true, false);
        assert_eq!(rt.layers["cn-drill"].active_adcode, "330000");
        assert!(back_rect.is_none());

        // Next frame renders `← 返回上一级` and stores `last_back_rect`.
        let back_rect =
            paint_at(&mut rt, 1.0, None, false, false).expect("province back button rect");
        assert!(rt.hit_test_back_button("cn-drill", back_rect.center()));
        assert!(!rt.hit_test_back_button("cn-drill", rect.right_bottom()));

        // Click Hangzhou (no `adcode` in GeoJSON) -> resolves 330100 via static lookup table.
        let hz_pt = rt.layers["cn-drill"]
            .camera
            .unwrap()
            .project(rect, 120.0, 30.0);
        paint_at(&mut rt, 1.1, Some(hz_pt), true, false);
        assert_eq!(rt.layers["cn-drill"].active_adcode, "330100");
        assert_eq!(rt.layers["cn-drill"].drill_stack.len(), 2);

        // Clicking back button twice returns 330100 -> 330000 -> 100000.
        let back_rect_hz =
            paint_at(&mut rt, 2.0, None, false, false).expect("city back button rect");
        paint_at(&mut rt, 2.1, Some(back_rect_hz.center()), true, false);
        assert_eq!(rt.layers["cn-drill"].active_adcode, "330000");
        let back_rect_zj =
            paint_at(&mut rt, 3.0, None, false, false).expect("province back button rect 2");
        paint_at(&mut rt, 3.1, Some(back_rect_zj.center()), true, false);
        assert_eq!(rt.layers["cn-drill"].active_adcode, "100000");
        assert!(rt.layers["cn-drill"].drill_stack.is_empty());
    }

    #[test]
    fn drill_back_from_direct_city_jump_requests_and_fits_parent_province() {
        let mut rt = Map2dRuntime::new();
        let st = rt.layers.entry("cn-jump".to_owned()).or_default();
        st.last_rect = Some(Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 500.0)));
        st.camera = Some(Camera2d {
            lon: 105.95,
            lat: 36.75,
            zoom: 4.65,
            projection: ProjectionMode::WebMercator,
        });
        rt.drill_to("cn-jump", "350200", "厦门市", 0.5);
        assert_eq!(rt.layers["cn-jump"].active_adcode, "350200");
        let _ = rt.drain_geo_requests();

        assert!(rt.drill_back("cn-jump", 1.0));
        assert_eq!(rt.layers["cn-jump"].active_adcode, "350000");
        assert!(
            rt.drain_geo_requests().iter().any(|r| r == "350000"),
            "drill_back to parent province must request 350000 GeoJSON"
        );
    }

    #[test]
    fn outline_max_drill_depth_and_back_button_corners_work_accurately() {
        let china_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "福建省", "adcode": 350000, "center": [118.1, 26.0] },
                "geometry": { "type": "Polygon", "coordinates": [[[116.0, 23.5], [120.5, 23.5], [120.5, 28.3], [116.0, 28.3], [116.0, 23.5]]] }
            }]
        }"#;
        let fj_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "厦门市" },
                "geometry": { "type": "Polygon", "coordinates": [[[117.8, 24.4], [118.4, 24.4], [118.4, 24.9], [117.8, 24.9], [117.8, 24.4]]] }
            }]
        }"#;

        let mut rt = Map2dRuntime::new();
        rt.register_geojson("china", china_geo).expect("china");
        rt.register_geojson("350000", fj_geo).expect("350000");

        let layer_d1 = make_layer(
            "cn-d1",
            "map-china",
            serde_json::json!({
                "outline": {
                    "maxDrillDepth": 1,
                    "backButtonPosition": "bottom-right",
                    "backButtonSize": 28,
                    "backButtonColor": "#fde047"
                }
            }),
        );
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 500.0));
        let ctx = egui::Context::default();
        let textures = FxHashMap::default();
        let paint_at =
            |rt: &mut Map2dRuntime, l: &LayerNode, t: f64, ptr: Option<Pos2>, clicked: bool| {
                let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
                    paint_map2d_widget_interactive(
                        rt,
                        ui.painter(),
                        rect,
                        l,
                        &textures,
                        t,
                        ptr,
                        clicked,
                        false,
                        true,
                    );
                });
                full.textures_delta.clear();
            };

        paint_at(&mut rt, &layer_d1, 0.0, None, false);
        let fj_pt = rt.layers["cn-d1"]
            .camera
            .unwrap()
            .project(rect, 118.1, 26.0);
        paint_at(&mut rt, &layer_d1, 0.1, Some(fj_pt), true);
        assert_eq!(rt.layers["cn-d1"].active_adcode, "350000");

        paint_at(&mut rt, &layer_d1, 1.0, None, false);
        let back_rect = rt.layers["cn-d1"]
            .last_back_rect
            .expect("bottom-right back button");
        assert!(
            back_rect.center().x > rect.center().x,
            "expected right half"
        );
        assert!(
            back_rect.center().y > rect.center().y,
            "expected bottom half"
        );

        // With maxDrillDepth=1, clicking Xiamen inside Fujian must stay at province 350000.
        let xm_pt = rt.layers["cn-d1"]
            .camera
            .unwrap()
            .project(rect, 118.1, 24.6);
        paint_at(&mut rt, &layer_d1, 1.1, Some(xm_pt), true);
        assert_eq!(rt.layers["cn-d1"].active_adcode, "350000");

        // Raising maxDrillDepth=2 allows drilling into Xiamen 350200.
        let layer_d2 = make_layer(
            "cn-d1",
            "map-china",
            serde_json::json!({ "outline": { "maxDrillDepth": 2 } }),
        );
        paint_at(&mut rt, &layer_d2, 1.2, Some(xm_pt), true);
        assert_eq!(rt.layers["cn-d1"].active_adcode, "350200");
    }

    #[test]
    fn blackgold_uses_satellite_tiles_with_warm_golden_sepia_relief() {
        let cfg = WhaleMap2dConfig::for_preset(Some("map-gis-blackgold"));
        assert_eq!(
            expand_tile_url(&cfg, 4, 13, 6),
            "/api/map2d/tile/satellite/4/13/6"
        );
        assert_eq!(tile_cache_key(&cfg, 4, 13, 6), "map2d:blackgold:f0:4/13/6");
        // Sunlit terrain pixel graded under BlackGold must yield warm golden-bronze (R > G > B).
        let mut terrain_px = [140u8, 132, 96, 255];
        apply_theme_and_filter_rgba(&mut terrain_px, MapTheme::BlackGold, &MapFilter::default());
        assert!(terrain_px[0] > terrain_px[1] && terrain_px[1] > terrain_px[2]);
        assert!(
            terrain_px[0] >= 35,
            "BlackGold relief must not crush sunlit terrain to black: {terrain_px:?}"
        );
    }

    #[test]
    fn live_satellite_tiles_suppress_coarse_basemap_vectors_and_zoom_tween_prefetches_target_lod() {
        let vectors = basemap::BasemapVectors::parse_json(
            r#"{
                "admin1": [],
                "rivers": [],
                "lakes": [],
                "roads": [{"sr": 1, "p": [[117.5, 24.2], [118.6, 25.0]]}]
            }"#,
        )
        .expect("parse synthetic basemap road");
        let cfg = WhaleMap2dConfig::for_preset(Some("map-gis-blackgold"));
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 500.0));
        let xiamen_cam = Camera2d {
            lon: 118.1,
            lat: 24.6,
            zoom: 10.0,
            projection: ProjectionMode::WebMercator,
        };

        // 1. Without loaded tiles (offline), coarse basemap road vector IS painted.
        let run_paths = |textures: &FxHashMap<String, (egui::TextureId, [f32; 2])>,
                         cam: Camera2d,
                         tween_to: Option<Camera2d>| {
            let ctx = egui::Context::default();
            let mut cache = tiles::TileLruCache::default();
            let mut reqs = Vec::new();
            let mut heat = heatmap::HeatmapCache::default();
            let mut wind = wind_field::WindFieldState::default();
            let mut noop = |_: &str| {};
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(egui::LayerId::background());
            paint_gis::paint_gis_map(
                &painter,
                rect,
                cam,
                &cfg,
                "bg-test",
                &mut cache,
                &mut reqs,
                &mut heat,
                &mut wind,
                textures,
                None,
                &mut noop,
                None,
                None,
                None,
                None,
                Some(&vectors),
                None,
                0.0,
                None,
                false,
                &mut None,
                &None,
                &mut None,
                &None,
                &mut None,
                &None,
                false,
                tween_to,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            let path_count = out
                .shapes
                .iter()
                .filter(|s| matches!(s.shape, egui::Shape::Path(_)))
                .count();
            (path_count, reqs)
        };

        let (offline_paths, initial_reqs) = run_paths(&FxHashMap::default(), xiamen_cam, None);
        assert!(
            offline_paths > 0,
            "offline mode must still draw coarse basemap vectors"
        );
        assert!(!initial_reqs.is_empty());

        // 2. With live satellite tiles present, coarse road vectors MUST be suppressed over Xiamen.
        let mut live_textures = FxHashMap::default();
        for r in &initial_reqs {
            live_textures.insert(r.key.clone(), (egui::TextureId::Managed(1), [256.0, 256.0]));
        }
        let (live_paths, _) = run_paths(&live_textures, xiamen_cam, None);
        assert_eq!(
            live_paths, 0,
            "live BlackGold satellite tiles must not be overlaid with coarse Natural Earth road lines"
        );

        // 3. During a drill zoom tween (z=4 -> z=10), tile requests MUST prefetch z=10 target LOD
        //    directly rather than spamming intermediate z=4/5/6 tiles.
        let china_cam = Camera2d {
            lon: 105.95,
            lat: 36.75,
            zoom: 4.5,
            projection: ProjectionMode::WebMercator,
        };
        let (_, tween_reqs) = run_paths(&FxHashMap::default(), china_cam, Some(xiamen_cam));
        assert!(
            !tween_reqs.is_empty(),
            "zoom tween must prefetch destination LOD tiles"
        );
        assert!(
            tween_reqs.iter().any(|r| r.z == 10),
            "zoom tween to z=10 must prefetch destination z=10 tiles, got zooms: {:?}",
            tween_reqs.iter().map(|r| r.z).collect::<Vec<_>>()
        );
        assert!(
            !tween_reqs.iter().any(|r| (4..10).contains(&r.z)),
            "zoom tween to z=10 must not spam intermediate z=4..9 tiles, got zooms: {:?}",
            tween_reqs.iter().map(|r| r.z).collect::<Vec<_>>()
        );
    }

    #[test]
    fn review_fixes_element_click_hidden_region_zorder_depth3_drill_and_deep_parent_fallback() {
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 500.0));
        let ctx = egui::Context::default();
        let textures = FxHashMap::default();

        // 1. Element click respects `clickable`, `minZoom..=maxZoom`, and emits `ElementClicked` with `popupLayerId`.
        let mut rt = Map2dRuntime::new();
        let china_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "福建省", "adcode": 350000, "center": [118.1, 26.0] },
                "geometry": { "type": "Polygon", "coordinates": [[[116.0, 23.5], [120.5, 23.5], [120.5, 28.3], [116.0, 28.3], [116.0, 23.5]]] }
            }]
        }"#;
        rt.register_geojson("china", china_geo).expect("china");
        let layer_el = make_layer(
            "gis-el",
            "map-gis-blackgold",
            serde_json::json!({
                "center": [118.1, 26.0],
                "zoom": 6.0,
                "elements": [
                    {
                        "id": "el-noclick",
                        "name": "不可点击",
                        "iconUrl": "/kits/map2d/icons/element/battery.webp",
                        "lon": 118.1,
                        "lat": 26.0,
                        "size": 40,
                        "zIndex": 200,
                        "clickable": false,
                        "popupLayerId": "pop-blocked"
                    },
                    {
                        "id": "el-ok",
                        "name": "储能电池",
                        "iconUrl": "/kits/map2d/icons/element/battery.webp",
                        "lon": 118.1,
                        "lat": 26.0,
                        "size": 40,
                        "zIndex": 120,
                        "minZoom": 4.0,
                        "maxZoom": 10.0,
                        "clickable": true,
                        "popupLayerId": "pop-battery"
                    }
                ]
            }),
        );
        let paint_el = |rt: &mut Map2dRuntime, l: &LayerNode, ptr: Option<Pos2>, click: bool| {
            let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
                paint_map2d_widget_interactive(
                    rt,
                    ui.painter(),
                    rect,
                    l,
                    &textures,
                    0.2,
                    ptr,
                    click,
                    false,
                    true,
                );
            });
            full.textures_delta.clear();
        };
        paint_el(&mut rt, &layer_el, None, false);
        let el_pt = rt.layers["gis-el"]
            .camera
            .unwrap()
            .project(rect, 118.1, 26.0);
        paint_el(&mut rt, &layer_el, Some(el_pt), true);
        let evs = rt.drain_events();
        assert!(
            evs.iter().any(|e| matches!(
                e,
                Map2dEvent::ElementClicked { element_id, popup_layer_id, .. }
                    if element_id == "el-ok" && popup_layer_id.as_deref() == Some("pop-battery")
            )),
            "clicking stacked elements must skip clickable=false top element and hit clickable=true element, got {evs:?}"
        );
        assert!(
            !evs.iter()
                .any(|e| matches!(e, Map2dEvent::RegionSelected { .. })),
            "clicking element must not also emit RegionSelected underneath"
        );

        // Out-of-zoom element (`maxZoom: 3.0` while camera is `z=6.0`) must not be hit-tested.
        let layer_zoom_cut = make_layer(
            "gis-el",
            "map-gis-blackgold",
            serde_json::json!({
                "center": [118.1, 26.0],
                "zoom": 6.0,
                "elements": [{
                    "id": "el-lowz",
                    "name": "低层级",
                    "iconUrl": "/kits/map2d/icons/element/battery.webp",
                    "lon": 118.1,
                    "lat": 26.0,
                    "size": 40,
                    "minZoom": 0.0,
                    "maxZoom": 3.0,
                    "clickable": true
                }]
            }),
        );
        paint_el(&mut rt, &layer_zoom_cut, Some(el_pt), true);
        let evs2 = rt.drain_events();
        assert!(
            !evs2
                .iter()
                .any(|e| matches!(e, Map2dEvent::ElementClicked { .. })),
            "element outside minZoom..=maxZoom must not be clickable"
        );

        // 2. Hidden region (`visible: false`) cannot be hovered, selected, or drilled.
        let layer_hidden_reg = make_layer(
            "gis-hide-reg",
            "map-gis-blackgold",
            serde_json::json!({
                "regionOverrides": [{ "adcode": "350000", "visible": false }]
            }),
        );
        paint_el(&mut rt, &layer_hidden_reg, None, false);
        let fj_pt = rt.layers["gis-hide-reg"]
            .camera
            .unwrap()
            .project(rect, 118.1, 26.0);
        paint_el(&mut rt, &layer_hidden_reg, Some(fj_pt), true);
        assert!(rt.layers["gis-hide-reg"].hovered_region.is_none());
        assert_eq!(rt.layers["gis-hide-reg"].active_adcode, "100000");

        // 3. `maxDrillDepth: 3` drills National -> Province -> City -> County (offline synthesis) & steps cleanly back.
        let fj_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "厦门市", "adcode": 350200, "center": [118.1, 24.6] },
                "geometry": { "type": "Polygon", "coordinates": [[[117.8, 24.4], [118.4, 24.4], [118.4, 24.9], [117.8, 24.9], [117.8, 24.4]]] }
            }]
        }"#;
        let xm_geo = r#"{
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "properties": { "name": "思明区", "adcode": 350203, "center": [118.1, 24.46] },
                "geometry": { "type": "Polygon", "coordinates": [[[118.02, 24.42], [118.20, 24.42], [118.20, 24.52], [118.02, 24.52], [118.02, 24.42]]] }
            }]
        }"#;
        rt.register_geojson("350000", fj_geo).expect("350000");
        rt.register_geojson("350200", xm_geo).expect("350200");
        let layer_d3 = make_layer(
            "cn-d3",
            "map-china",
            serde_json::json!({ "outline": { "maxDrillDepth": 3 } }),
        );
        paint_el(&mut rt, &layer_d3, None, false);
        let p_fj = rt.layers["cn-d3"]
            .camera
            .unwrap()
            .project(rect, 118.1, 26.0);
        paint_el(&mut rt, &layer_d3, Some(p_fj), true);
        assert_eq!(rt.layers["cn-d3"].active_adcode, "350000");
        // Settle tween & drill to Xiamen (depth 2).
        let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
            paint_map2d_widget_interactive(
                &mut rt,
                ui.painter(),
                rect,
                &layer_d3,
                &textures,
                1.5,
                None,
                false,
                false,
                true,
            );
        });
        full.textures_delta.clear();
        let p_xm = rt.layers["cn-d3"]
            .camera
            .unwrap()
            .project(rect, 118.1, 24.6);
        let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
            paint_map2d_widget_interactive(
                &mut rt,
                ui.painter(),
                rect,
                &layer_d3,
                &textures,
                1.6,
                Some(p_xm),
                true,
                false,
                true,
            );
        });
        full.textures_delta.clear();
        assert_eq!(rt.layers["cn-d3"].active_adcode, "350200");
        // Settle tween & drill to Siming District 350203 (depth 3).
        let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
            paint_map2d_widget_interactive(
                &mut rt,
                ui.painter(),
                rect,
                &layer_d3,
                &textures,
                3.0,
                None,
                false,
                false,
                true,
            );
        });
        full.textures_delta.clear();
        let p_sm = rt.layers["cn-d3"]
            .camera
            .unwrap()
            .project(rect, 118.1, 24.46);
        let mut full = ctx.run_ui(egui::RawInput::default(), |ui| {
            paint_map2d_widget_interactive(
                &mut rt,
                ui.painter(),
                rect,
                &layer_d3,
                &textures,
                3.1,
                Some(p_sm),
                true,
                false,
                true,
            );
        });
        full.textures_delta.clear();
        assert_eq!(rt.layers["cn-d3"].active_adcode, "350203");
        assert_eq!(rt.layers["cn-d3"].drill_stack.len(), 3);
        assert!(
            rt.has_geojson("350203"),
            "leaf district must be synthesized immediately from parent city"
        );
        assert!(rt.drill_back("cn-d3", 3.5));
        assert_eq!(rt.layers["cn-d3"].active_adcode, "350200");
        assert!(rt.drill_back("cn-d3", 4.0));
        assert_eq!(rt.layers["cn-d3"].active_adcode, "350000");
        assert!(rt.drill_back("cn-d3", 4.5));
        assert_eq!(rt.layers["cn-d3"].active_adcode, "100000");

        // 4. Parent-tile fallback resolves cached z=4 tile from z=11 (7 levels deep) without ocean flash.
        let mut cache = tiles::TileLruCache::default();
        let mut tex_map = FxHashMap::default();
        let z4_key = "map2d:blackgold:f0:4/13/6".to_owned();
        cache.record_loaded(4, 13, 6, z4_key.clone());
        tex_map.insert(z4_key, (egui::TextureId::Managed(9), [256.0, 256.0]));
        let (tx11, ty11) = (13u32 << 7, 6u32 << 7);
        let parent = cache.find_parent_texture(11, tx11, ty11, &tex_map);
        assert!(
            parent.is_some(),
            "z=11 tile must find cached z=4 ancestor during drill zoom tween"
        );

        // 5. LightBlue national view (`z=4.2`) still draws province labels when AMap tiles are present.
        let mut lb_cfg = WhaleMap2dConfig::for_preset(Some("map-gis-lightblue"));
        lb_cfg.show_south_china_sea = false;
        let lb_cam = Camera2d {
            lon: 118.1,
            lat: 26.0,
            zoom: 4.2,
            projection: ProjectionMode::WebMercator,
        };
        let mut lb_cache = tiles::TileLruCache::default();
        let mut lb_reqs = Vec::new();
        let mut lb_heat = heatmap::HeatmapCache::default();
        let mut lb_wind = wind_field::WindFieldState::default();
        let mut noop = |_: &str| {};
        let geo_cn = GeoCollection::parse_json(china_geo).expect("cn");
        let (z_lb, tiles_lb) = lb_cam.visible_tiles_hidpi(rect, 1, 18, 1.0, 1.0);
        let mut lb_tex = FxHashMap::default();
        for (tx, ty, _) in tiles_lb {
            let k = tiles::tile_cache_key_hidpi(&lb_cfg, z_lb, tx, ty, 1.0);
            lb_tex.insert(k, (egui::TextureId::Managed(2), [256.0, 256.0]));
        }
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_gis::paint_gis_map(
            &painter,
            rect,
            lb_cam,
            &lb_cfg,
            "lb-lbl",
            &mut lb_cache,
            &mut lb_reqs,
            &mut lb_heat,
            &mut lb_wind,
            &lb_tex,
            None,
            &mut noop,
            Some(&geo_cn),
            None,
            None,
            None,
            None,
            None,
            0.0,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
            None,
        );
        let mut out_lb = ctx.end_pass();
        out_lb.textures_delta.clear();
        let text_shapes = out_lb
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Text(_)))
            .count();
        assert!(
            text_shapes >= 2,
            "LightBlue at national z=4.2 must draw province labels (+ scale bar), got {text_shapes}"
        );
    }

    #[test]
    fn paints_weather_heatmap_wave_isoline_modellib_icons_and_outline_legend() {
        let ctx = egui::Context::default();
        let rect = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(640.0, 420.0));
        let cam = Camera2d {
            lon: 112.0,
            lat: 32.0,
            zoom: 4.5,
            projection: ProjectionMode::WebMercator,
        };

        let mut cfg = WhaleMap2dConfig::for_preset(Some("map-gis-blackgold"));
        cfg.weather_heatmap.enabled = true;
        cfg.weather_wave.enabled = true;
        cfg.weather_isoline.enabled = true;
        cfg.weather_isoline.fill_bands = true;
        cfg.elements.push(MapElementItem {
            id: "el-es-1".to_owned(),
            name: "并离网柜".to_owned(),
            icon_url: "/kits/modellib/thumbs/datacenter-kit/dc-pdu-cabinet.webp".to_owned(),
            lon: 112.0,
            lat: 32.0,
            ..MapElementItem::default()
        });
        cfg.flylines.push(MapFlyline {
            id: "fl-traj".to_owned(),
            name: "飞线轨迹".to_owned(),
            from: [108.0, 30.0],
            to: [120.0, 31.0],
            trail_glow: Some(true),
            show_label: Some(true),
            ..MapFlyline::default()
        });
        cfg.polylines.push(MapPolyline {
            id: "pl-dash".to_owned(),
            name: "线段样式二".to_owned(),
            points: vec![[106.0, 28.0], [116.0, 36.0]],
            line_type: Some("dashed".to_owned()),
            dash_length: Some(12.0),
            dash_gap: Some(10.0),
            ..MapPolyline::default()
        });

        let mut cache = tiles::TileLruCache::default();
        let mut tile_reqs = Vec::new();
        let mut heat_cache = heatmap::HeatmapCache::default();
        let mut wind_state = wind_field::WindFieldState::default();
        let mut requested_icons = Vec::<String>::new();
        let mut req_icon = |u: &str| requested_icons.push(u.to_owned());

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        paint_gis::paint_gis_map(
            &painter,
            rect,
            cam,
            &cfg,
            "weather-test",
            &mut cache,
            &mut tile_reqs,
            &mut heat_cache,
            &mut wind_state,
            &FxHashMap::default(),
            None,
            &mut req_icon,
            None,
            None,
            None,
            None,
            None,
            None,
            1.25,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
            None,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(
            out.shapes.len() > 80,
            "weather heatmap + wave + isoline + plotting should produce rich shapes, got {}",
            out.shapes.len()
        );
        assert!(
            requested_icons
                .iter()
                .any(|u| u == "/kits/modellib/thumbs/datacenter-kit/dc-pdu-cabinet.webp"),
            "modellib element thumbnails must be allowed by plotting icon loader: {requested_icons:?}"
        );

        // Outline map custom data_colors + legend bar
        let mut out_cfg = WhaleMap2dConfig::for_preset(Some("map-china"));
        out_cfg.outline.data_colors = vec!["#0ea5e9".into(), "#f59e0b".into(), "#ef4444".into()];
        out_cfg.outline.legend.enabled = true;
        out_cfg.outline.legend.position = "bottom-left".into();
        out_cfg.outline.tooltip.enabled = true;
        out_cfg.outline.tooltip.show_title = true;
        out_cfg.outline.tooltip.title_text = "指标详情".into();

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter2 = ctx.layer_painter(egui::LayerId::background());
        let mut noop = |_: &str| {};
        paint_outline::paint_outline_map(
            &painter2,
            rect,
            cam,
            &out_cfg,
            "outline-legend",
            &mut heat_cache,
            &FxHashMap::default(),
            &mut noop,
            None,
            0.5,
            None,
            false,
            &mut None,
            &None,
            &mut None,
            &None,
            &mut None,
            &None,
            false,
        );
        let mut out2 = ctx.end_pass();
        out2.textures_delta.clear();
        let legend_texts = out2
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Text(_)))
            .count();
        assert!(legend_texts >= 2, "outline legend must paint 低/高 labels");
    }

    #[test]
    fn review_fixes_weather_mesh_overlay_anim_outline_autofit_and_layer_styles() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let cam = Camera2d {
            lon: 108.0,
            lat: 33.0,
            zoom: 4.2,
            projection: ProjectionMode::WebMercator,
        };

        // 1. Weather heatmap renders as a single seamless Mesh (zero overlapping Rect seams)
        //    and isoline honors `interval` spacing + seamless Mesh fill_bands.
        let mut wh = config::WeatherHeatmapConfig {
            enabled: true,
            radius_px: 60.0,
            blur: 0.4,
            ..Default::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        weather::paint_weather_heatmap(
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            cam,
            &wh,
            0.5,
        );
        let mut hm_out = ctx.end_pass();
        hm_out.textures_delta.clear();
        let hm_meshes = hm_out
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Mesh(_)))
            .count();
        let hm_rects = hm_out
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Rect(_)))
            .count();
        assert_eq!(
            hm_meshes, 1,
            "weather heatmap must paint as a single seamless Mesh"
        );
        assert_eq!(
            hm_rects, 0,
            "weather heatmap must not paint overlapping Rect cells"
        );
        wh.radius_px = 18.0;
        wh.blur = 1.4;
        assert!(
            (weather::sample_synoptic_field_scaled(108.0, 33.0, 0.0, 0.6)
                - weather::sample_synoptic_field_scaled(108.0, 33.0, 0.0, 1.8))
            .abs()
                > 1e-3,
            "radius_px spread must visibly change synoptic field sampling"
        );

        let iso_coarse = config::WeatherIsolineConfig {
            enabled: true,
            interval: 10.0,
            fill_bands: true,
            ..Default::default()
        };
        let iso_fine = config::WeatherIsolineConfig {
            enabled: true,
            interval: 2.0,
            fill_bands: false,
            ..Default::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        weather::paint_weather_isoline(
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            cam,
            &iso_coarse,
            true,
            0.5,
        );
        let mut iso_c_out = ctx.end_pass();
        iso_c_out.textures_delta.clear();
        let band_meshes = iso_c_out
            .shapes
            .iter()
            .filter(|s| matches!(s.shape, egui::Shape::Mesh(_)))
            .count();
        assert_eq!(
            band_meshes, 1,
            "isoline fill_bands must use a single seamless Mesh"
        );

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        weather::paint_weather_isoline(
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            cam,
            &iso_fine,
            true,
            0.5,
        );
        let mut iso_f_out = ctx.end_pass();
        iso_f_out.textures_delta.clear();
        assert!(
            iso_f_out.shapes.len() > iso_c_out.shapes.len(),
            "smaller isoline interval (2 hPa vs 10 hPa) must emit more contour segments: {} vs {}",
            iso_f_out.shapes.len(),
            iso_c_out.shapes.len()
        );

        let mk_layer = |id: &str, preset: &str, content: Option<String>| LayerNode {
            id: id.to_owned(),
            name: id.to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some(preset.to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content,
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        // 2. Outline map does NOT jump to default zoom when inspector writes JSON envelope,
        //    AND refits cleanly when `rect` or `outline.padding` changes.
        let mut rt = Map2dRuntime::new();
        let raw_layer = mk_layer("outline-fit", "map-china", None);
        let paint_one = |rt: &mut Map2dRuntime, l: &LayerNode, r: Rect, t: f64| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(r),
                ..Default::default()
            });
            let p = ctx.layer_painter(egui::LayerId::background());
            paint_map2d_widget_interactive(
                rt,
                &p,
                r,
                l,
                &FxHashMap::default(),
                t,
                None,
                false,
                false,
                false,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            out.shapes
        };
        paint_one(&mut rt, &raw_layer, rect, 0.1);
        let z0 = rt.layers["outline-fit"].camera.expect("init cam").zoom;
        assert!(
            z0 < 3.6,
            "640x420 China outline must fit cleanly below z=3.6, got {z0}"
        );

        // Simulate first inspector edit writing slightly different `center`/`zoom` in JSON envelope
        let edited_env = serde_json::json!({
            "__whaleMap2d": {
                "center": [104.2, 35.8],
                "zoom": 4.5,
                "outline": {
                    "showAxis": true,
                    "showBars": true,
                    "showBreathing": true,
                    "breathingShape": "diamond",
                    "breathingShowName": true,
                    "displayAnim": { "enabled": true, "durationSec": 1.0, "loop": true },
                    "legend": { "enabled": true, "position": "top-center", "iconShape": "diamond" },
                    "tooltip": { "enabled": true, "valueColor": "#facc15", "dataFormat": "percent", "thousandSeparator": true },
                    "padding": { "topMode": "custom", "topPx": 90, "rightMode": "custom", "rightPx": 90, "bottomMode": "custom", "bottomPx": 90, "leftMode": "custom", "leftPx": 90 }
                }
            }
        })
        .to_string();
        let edited_layer = mk_layer("outline-fit", "map-china", Some(edited_env));
        let shapes_padded = paint_one(&mut rt, &edited_layer, rect, 1.5);
        let st = &rt.layers["outline-fit"];
        let z_padded = st.camera.expect("padded cam").zoom;
        assert!(
            st.tween.is_none(),
            "outline map inspector edit must never trigger unwanted cfg_camera_changed zoom tween"
        );
        assert!(
            z_padded < z0,
            "90px custom outline.padding must zoom out relative to default 18px: {z_padded} vs {z0}"
        );
        assert!(
            st.overlay_animating,
            "outline displayAnim/showBreathing must drive overlay_animating"
        );
        let texts: Vec<String> = shapes_padded
            .iter()
            .filter_map(|s| match &s.shape {
                egui::Shape::Text(t) => Some(t.galley.text().to_owned()),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|t| t.contains("经度")) && texts.iter().any(|t| t.contains("纬度")),
            "outline.showAxis must paint X/Y axis titles: {texts:?}"
        );

        // 3. Hiding `weather-wave` or disabling `flylineLayerStyle.visible` stops `overlay_animating`
        //    and suppresses rendering cleanly.
        let wave_on_layer = mk_layer(
            "gis-wave-hide",
            "map-gis-blackgold",
            Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "weatherWave": { "enabled": true, "minZoom": 0, "maxZoom": 19 },
                        "flylines": [{ "id": "f1", "name": "A-B", "from": [104.0, 30.0], "to": [120.0, 31.0] }],
                        "flylineLayerStyle": { "visible": true, "lineType": "dashed", "animate": true, "showFlyObject": false }
                    }
                })
                .to_string(),
            ),
        );
        paint_one(&mut rt, &wave_on_layer, rect, 0.2);
        assert!(
            rt.layers["gis-wave-hide"].overlay_animating,
            "visible wave + animated flyline must animate"
        );

        let wave_hidden_layer = mk_layer(
            "gis-wave-hide",
            "map-gis-blackgold",
            Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "weatherWave": { "enabled": true, "minZoom": 0, "maxZoom": 19 },
                        "hiddenGroups": ["weather-wave"],
                        "flylines": [{ "id": "f1", "name": "A-B", "from": [104.0, 30.0], "to": [120.0, 31.0] }],
                        "flylineLayerStyle": { "visible": false, "animate": true },
                        "polylines": [{ "id": "p1", "name": "R1", "points": [[104.0, 30.0], [116.0, 39.0]], "pattern": "arrow" }],
                        "polylineLayerStyle": { "visible": false },
                        "markers": [{ "id": "m1", "name": "M1", "lon": 116.0, "lat": 39.0, "shape": "pulse" }],
                        "markerLayerStyle": { "visible": false }
                    }
                })
                .to_string(),
            ),
        );
        paint_one(&mut rt, &wave_hidden_layer, rect, 0.4);
        assert!(
            !rt.layers["gis-wave-hide"].overlay_animating,
            "hidden weather-wave + visible=false flylines/polylines/markers must stop overlay_animating"
        );
    }

    #[test]
    fn outline_maps_fill_and_center_across_editor_zoom_and_publish() {
        let ctx = egui::Context::default();
        let mk_layer = |id: &str, preset: &str| LayerNode {
            id: id.to_owned(),
            name: id.to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some(preset.to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        // Simulate real china-provinces.geojson whose Hainan + 100000_JD reach lat 3.4°.
        let china_with_nansha = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "adcode": "650000", "name": "新疆维吾尔自治区", "center": [87.6, 43.8] },
                    "geometry": { "type": "Polygon", "coordinates": [[[73.5, 35.0], [96.0, 35.0], [96.0, 49.0], [73.5, 49.0], [73.5, 35.0]]] }
                },
                {
                    "type": "Feature",
                    "properties": { "adcode": "230000", "name": "黑龙江省", "center": [127.0, 48.0] },
                    "geometry": { "type": "Polygon", "coordinates": [[[121.0, 43.5], [135.1, 43.5], [135.1, 53.56], [121.0, 53.56], [121.0, 43.5]]] }
                },
                {
                    "type": "Feature",
                    "properties": { "adcode": "460000", "name": "海南省", "center": [109.8, 19.2] },
                    "geometry": { "type": "MultiPolygon", "coordinates": [
                        [[[108.6, 18.2], [111.0, 18.2], [111.0, 20.1], [108.6, 20.1], [108.6, 18.2]]],
                        [[[112.0, 3.82], [112.5, 3.82], [112.5, 4.2], [112.0, 4.2], [112.0, 3.82]]]
                    ] }
                },
                {
                    "type": "Feature",
                    "properties": { "adcode": "100000_JD", "name": "" },
                    "geometry": { "type": "Polygon", "coordinates": [[[108.2, 3.4], [122.8, 3.4], [122.8, 24.5], [108.2, 24.5], [108.2, 3.4]]] }
                }
            ]
        }"#;

        let mut rt = Map2dRuntime::new();
        rt.register_geojson("china", china_with_nansha)
            .expect("china geo");

        for (label, rect, preset, bounds) in [
            (
                "china-publish-100",
                Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0)),
                "map-china",
                GeoBounds::CHINA,
            ),
            (
                "china-editor-44",
                Rect::from_min_size(Pos2::ZERO, egui::vec2(281.6, 184.8)),
                "map-china",
                GeoBounds::CHINA,
            ),
            (
                "world-editor-44",
                Rect::from_min_size(Pos2::ZERO, egui::vec2(281.6, 184.8)),
                "map-world",
                GeoBounds::WORLD,
            ),
            (
                "usa-publish-100",
                Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0)),
                "map-usa",
                GeoBounds::USA,
            ),
        ] {
            let layer = mk_layer(label, preset);
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            paint_map2d_widget(
                &mut rt,
                &ctx.layer_painter(egui::LayerId::background()),
                rect,
                &layer,
                &FxHashMap::default(),
                0.1,
                None,
                false,
                false,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            let cam = rt.layers[label].camera.expect("fitted camera");
            let tl = cam.project(rect, bounds.min_lon, bounds.max_lat);
            let br = cam.project(rect, bounds.max_lon, bounds.min_lat);
            let span_w = (br.x - tl.x).abs();
            let span_h = (br.y - tl.y).abs();
            let fill_ratio = (span_w / rect.width()).max(span_h / rect.height());
            assert!(
                (0.80..=0.99).contains(&fill_ratio),
                "{label} must cleanly fill its frame (got ratio={fill_ratio:.3}, span={span_w:.1}x{span_h:.1} in {}x{})",
                rect.width(),
                rect.height()
            );
            let mid_x = (tl.x + br.x) * 0.5;
            let mid_y = (tl.y + br.y) * 0.5;
            assert!(
                (mid_x - rect.center().x).abs() < 2.0 && (mid_y - rect.center().y).abs() < 2.0,
                "{label} must stay centered (mid=({mid_x:.1},{mid_y:.1}) vs center=({:.1},{:.1}))",
                rect.center().x,
                rect.center().y
            );
        }
    }

    #[test]
    fn weather_wave_strictly_masks_inland_and_renders_over_oceans() {
        // Inland coordinates (Xinjiang, Tibet, Gansu, Mongolia, Beijing) must NOT be ocean.
        for (name, lon, lat) in [
            ("Xinjiang", 85.0, 42.0),
            ("Tibet", 91.0, 31.0),
            ("Gansu", 103.8, 36.1),
            ("Mongolia", 106.9, 47.9),
            ("Beijing", 116.4, 39.9),
        ] {
            assert!(
                !weather::is_ocean_point(lon, lat, None),
                "inland point {name} ({lon}, {lat}) must be masked out as land"
            );
        }
        // Ocean / coastal sea coordinates must be accepted.
        for (name, lon, lat) in [
            ("East China Sea", 125.0, 29.0),
            ("South China Sea", 115.0, 15.0),
            ("Philippine Sea", 132.0, 22.0),
            ("Yellow Sea", 123.0, 35.0),
        ] {
            assert!(
                weather::is_ocean_point(lon, lat, None),
                "ocean point {name} ({lon}, {lat}) must be recognized as ocean"
            );
        }

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let wave_cfg = config::WeatherWaveConfig {
            enabled: true,
            ..Default::default()
        };

        // Strictly inland camera centered on Tibet/Qinghai/Xinjiang at zoom 5.8 -> zero waves.
        let inland_cam = Camera2d {
            lon: 90.0,
            lat: 35.0,
            zoom: 5.8,
            projection: ProjectionMode::WebMercator,
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        weather::paint_weather_wave(
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            inland_cam,
            &wave_cfg,
            None,
            false,
            1.0,
        );
        let mut inland_out = ctx.end_pass();
        inland_out.textures_delta.clear();
        assert_eq!(
            inland_out.shapes.len(),
            0,
            "waves must NOT render over strictly inland Tibet/Xinjiang viewport"
        );

        // Ocean camera centered on East/South China Sea -> waves MUST render.
        let ocean_cam = Camera2d {
            lon: 126.0,
            lat: 24.0,
            zoom: 5.0,
            projection: ProjectionMode::WebMercator,
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        weather::paint_weather_wave(
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            ocean_cam,
            &wave_cfg,
            None,
            false,
            1.0,
        );
        let mut ocean_out = ctx.end_pass();
        ocean_out.textures_delta.clear();
        assert!(
            !ocean_out.shapes.is_empty(),
            "waves must render visibly over East/South China Sea viewport"
        );
    }

    #[test]
    fn strip_opaque_icon_backdrop_mats_studio_card_and_preserves_transparent_icons() {
        // 1. Opaque 16x16 dark-slate studio card RGB(29, 40, 55) with bright cyan object in center.
        let (w, h) = (16u32, 16u32);
        let mut studio = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let idx = ((y * w + x) * 4) as usize;
                let in_obj = (5..=10).contains(&x) && (5..=10).contains(&y);
                let (r, g, b) = if in_obj {
                    (190, 210, 230)
                } else {
                    (29, 40, 55)
                };
                studio[idx] = r;
                studio[idx + 1] = g;
                studio[idx + 2] = b;
                studio[idx + 3] = 255;
            }
        }
        strip_opaque_icon_backdrop_rgba(&mut studio, w, h);
        assert_eq!(studio[3], 0, "studio corner pixel must become transparent");
        let center_idx = ((8 * w + 8) * 4) as usize;
        assert_eq!(
            studio[center_idx + 3],
            255,
            "center 3D object must stay fully opaque"
        );

        // 2. Already-transparent PNG/WebP icon must stay untouched.
        let mut transparent_icon = vec![0u8; (w * h * 4) as usize];
        transparent_icon[center_idx] = 29;
        transparent_icon[center_idx + 1] = 40;
        transparent_icon[center_idx + 2] = 55;
        transparent_icon[center_idx + 3] = 255;
        let orig = transparent_icon.clone();
        strip_opaque_icon_backdrop_rgba(&mut transparent_icon, w, h);
        assert_eq!(
            transparent_icon, orig,
            "already-transparent icon must not be altered"
        );
    }

    #[test]
    fn icon_postfx_key_roundtrip_and_rgba_filters_preserve_transparency() {
        let mut el = MapElementItem {
            id: "el-1".to_owned(),
            name: "并离网柜".to_owned(),
            icon_url: "/kits/modellib/thumbs/datacenter-kit/dc-pdu-cabinet.webp".to_owned(),
            ..Default::default()
        };
        assert_eq!(
            tiles::element_icon_cache_key(&el),
            "map2d:icon:/kits/modellib/thumbs/datacenter-kit/dc-pdu-cabinet.webp"
        );
        assert!(tiles::parse_icon_postfx_from_key(&tiles::element_icon_cache_key(&el)).is_none());

        el.filter_enabled = true;
        el.grayscale = 100.0;
        el.invert = 100.0;
        el.brightness = 180.0;
        el.blur_px = 4.0;
        el.blend_mode = "screen".to_owned();
        let fkey = tiles::element_icon_cache_key(&el);
        assert!(tiles::is_icon_texture_key(&fkey));
        assert_eq!(
            tiles::extract_icon_url_from_key(&fkey),
            Some("/kits/modellib/thumbs/datacenter-kit/dc-pdu-cabinet.webp")
        );
        let (flt, blur, blend) = tiles::parse_icon_postfx_from_key(&fkey).expect("parse postfx");
        assert!(flt.enabled);
        assert!((flt.grayscale - 100.0).abs() < 0.1);
        assert!((flt.invert - 100.0).abs() < 0.1);
        assert!((flt.brightness - 180.0).abs() < 0.1);
        assert!((blur - 4.0).abs() < 0.1);
        assert_eq!(blend, "screen");

        // Verify RGBA pixel mutation preserves alpha=0 border and modifies opaque center pixels.
        let (w, h) = (12u32, 12u32);
        let mut buf = vec![0u8; (w * h * 4) as usize];
        for y in 4..8 {
            for x in 4..8 {
                let i = ((y * w + x) * 4) as usize;
                buf[i] = 200;
                buf[i + 1] = 60;
                buf[i + 2] = 40;
                buf[i + 3] = 255;
            }
        }
        let before_center =
            buf[((5 * w + 5) * 4) as usize..((5 * w + 5) * 4 + 4) as usize].to_vec();
        apply_icon_postfx_rgba(&mut buf, w, h, &flt, 0.0, "normal");
        assert_eq!(buf[3], 0, "transparent corner must remain transparent");
        let after_center = &buf[((5 * w + 5) * 4) as usize..((5 * w + 5) * 4 + 4) as usize];
        assert_ne!(
            after_center,
            before_center.as_slice(),
            "postfx must transform opaque pixels"
        );
        assert!(
            after_center[0].abs_diff(after_center[1]) <= 2
                && after_center[1].abs_diff(after_center[2]) <= 2,
            "100% grayscale must neutralize chroma: got {after_center:?}"
        );

        // Separable blur spreads alpha softly without producing dark fringes.
        apply_icon_postfx_rgba(&mut buf, w, h, &MapFilter::default(), 4.0, "screen");
        assert_eq!(buf[3], 0, "far corner stays transparent");
    }

    #[test]
    fn shape_layer_styles_and_vector_layer_styles_drive_rendering() {
        let mut runtime = Map2dRuntime::new();
        let rect = Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(640.0, 420.0));
        let mut cfg = WhaleMap2dConfig::for_preset(Some("map-gis-basic"));
        cfg.shapes.push(MapShape {
            id: "c1".to_owned(),
            kind: "circle".to_owned(),
            name: "监控圈".to_owned(),
            center: Some([105.0, 35.0]),
            radius_km: Some(250.0),
            points: Vec::new(),
            fill_color: Some("#38bdf840".to_owned()),
            stroke_color: Some("#38bdf8".to_owned()),
            stroke_width: Some(2.0),
            line_type: None,
            show_label: Some(true),
        });
        cfg.shapes.push(MapShape {
            id: "p1".to_owned(),
            kind: "polygon".to_owned(),
            name: "区域A".to_owned(),
            center: None,
            radius_km: None,
            points: vec![[100.0, 30.0], [110.0, 30.0], [110.0, 38.0], [100.0, 38.0]],
            fill_color: Some("#22c55e40".to_owned()),
            stroke_color: Some("#22c55e".to_owned()),
            stroke_width: Some(2.0),
            line_type: None,
            show_label: Some(true),
        });
        cfg.circle_layer_style.visible = false;
        cfg.polygon_layer_style.visible = true;
        cfg.polygon_layer_style.line_type = "dashed".to_owned();
        cfg.polygon_layer_style.fill_color = "#ff005580".to_owned();

        let mut layer = LayerNode {
            id: "gis-shapes".to_owned(),
            name: "gis-shapes".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-basic".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(serde_json::json!({ "__whaleMap2d": &cfg }).to_string()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let ctx = egui::Context::default();
        let textures = FxHashMap::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        paint_map2d_widget(
            &mut runtime,
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &layer,
            &textures,
            1.0,
            None,
            false,
            true,
        );
        let mut out_hidden_circle = ctx.end_pass();
        out_hidden_circle.textures_delta.clear();
        let shapes_when_circle_hidden = out_hidden_circle.shapes.len();

        // Now turn circles ON with dashed border -> total painted shapes must strictly increase.
        cfg.circle_layer_style.visible = true;
        cfg.circle_layer_style.line_type = "dashed".to_owned();
        layer.widget_config.content = Some(serde_json::json!({ "__whaleMap2d": &cfg }).to_string());
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        paint_map2d_widget(
            &mut runtime,
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &layer,
            &textures,
            1.1,
            None,
            false,
            true,
        );
        let mut out_visible_circle = ctx.end_pass();
        out_visible_circle.textures_delta.clear();
        assert!(
            out_visible_circle.shapes.len() > shapes_when_circle_hidden,
            "circleLayerStyle.visible & dashed border must control circle rendering"
        );
    }

    #[test]
    fn outline_drill_back_preserves_axis_and_custom_padding_without_jump() {
        let mut runtime = Map2dRuntime::new();
        let rect = Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(640.0, 420.0));
        let mut cfg = WhaleMap2dConfig::for_preset(Some("map-china"));
        cfg.outline.show_axis = true;
        cfg.outline.padding.left_mode = "custom".to_owned();
        cfg.outline.padding.left_px = 72.0;
        cfg.outline.padding.bottom_mode = "custom".to_owned();
        cfg.outline.padding.bottom_px = 56.0;

        let layer = LayerNode {
            id: "china-axis-pad".to_owned(),
            name: "china-axis-pad".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-china".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig {
                content: Some(serde_json::json!({ "__whaleMap2d": &cfg }).to_string()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let ctx = egui::Context::default();
        let textures = FxHashMap::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        paint_map2d_widget(
            &mut runtime,
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &layer,
            &textures,
            0.0,
            None,
            false,
            true,
        );
        let mut init_out = ctx.end_pass();
        init_out.textures_delta.clear();
        let initial_cam = runtime.layers["china-axis-pad"]
            .camera
            .expect("initial cam");

        runtime.drill_to("china-axis-pad", "440000", "广东省", 0.5);
        assert!(runtime.drill_back("china-axis-pad", 1.5));
        let return_target = runtime.layers["china-axis-pad"]
            .tween
            .expect("return tween")
            .to;
        assert!(
            (return_target.lon - initial_cam.lon).abs() < 1e-3
                && (return_target.lat - initial_cam.lat).abs() < 1e-3
                && (return_target.zoom - initial_cam.zoom).abs() < 1e-3,
            "drill_back to root must target exact outline_pad camera without post-tween jump: initial={initial_cam:?}, target={return_target:?}"
        );
    }

    #[test]
    fn high_res_ocean_mask_blocks_tokyo_peninsulas_while_allowing_open_seas() {
        assert!(
            !weather::is_ocean_point(138.9, 34.8, None),
            "Izu Peninsula must be masked as land"
        );
        assert!(
            !weather::is_ocean_point(140.2, 35.2, None),
            "Boso Peninsula must be masked as land"
        );
        assert!(
            !weather::is_ocean_point(139.69, 35.69, None),
            "Tokyo must be masked as land"
        );
        assert!(
            !weather::is_ocean_point(121.47, 31.23, None),
            "Shanghai must be masked as land"
        );
        assert!(
            weather::is_ocean_point(142.0, 34.0, None),
            "Pacific off Tokyo must be ocean"
        );
        assert!(
            weather::is_ocean_point(125.0, 29.0, None),
            "East China Sea must be ocean"
        );
        assert!(
            weather::is_ocean_point(114.5, 16.5, None),
            "South China Sea must be ocean"
        );
    }

    #[test]
    fn dashed_closed_ring_preserves_gaps_across_short_chords() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 200.0));
        let segs = 64usize;
        let r = 40.0_f32;
        let ring: Vec<egui::Pos2> = (0..segs)
            .map(|i| {
                let ang = (i as f32 / segs as f32) * std::f32::consts::TAU;
                egui::pos2(100.0 + r * ang.cos(), 100.0 + r * ang.sin())
            })
            .collect();
        let circumference = std::f32::consts::TAU * r;

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        paint_outline::paint_styled_closed_ring(
            &ctx.layer_painter(egui::LayerId::background()),
            &ring,
            egui::Stroke::new(2.0, egui::Color32::RED),
            "dashed",
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();

        let drawn_len: f32 = out
            .shapes
            .iter()
            .filter_map(|cs| match &cs.shape {
                egui::Shape::LineSegment { points, .. } => Some(points[0].distance(points[1])),
                _ => None,
            })
            .sum();
        let duty = drawn_len / circumference;
        assert!(
            (0.50..=0.66).contains(&duty),
            "dashed ring with ~3.9px chords must draw ~58.3% duty cycle (7/(7+5)), got {duty:.3} (drawn={drawn_len:.1}, circ={circumference:.1})"
        );
    }

    #[test]
    fn gis_custom_geojson_and_wfs_overlays_coexist_with_independent_styles_and_visibility() {
        let mut rt = Map2dRuntime::default();
        let geo_url = "/api/map2d/geo/330000";
        let wfs_url = "/api/map2d/geo/340000";
        let geo_sample = r#"{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"浙江测试区"},"geometry":{"type":"Polygon","coordinates":[[[119.0,29.0],[121.0,29.0],[121.0,31.0],[119.0,31.0],[119.0,29.0]]]}}]}"#;
        let wfs_sample = r#"{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"安徽测试区"},"geometry":{"type":"Polygon","coordinates":[[[116.0,30.5],[118.0,30.5],[118.0,32.5],[116.0,32.5],[116.0,30.5]]]}}]}"#;

        let make_gis = |hidden: serde_json::Value| {
            make_layer(
                "gis-vec",
                "map-gis-darkblue",
                serde_json::json!({
                    "center": [118.5, 30.8],
                    "zoom": 6.2,
                    "geoJsonUrl": geo_url,
                    "wfsUrl": wfs_url,
                    "hiddenGroups": hidden,
                    "geoJsonLayerStyle": {
                        "visible": true,
                        "zIndex": 30,
                        "minZoom": 4,
                        "maxZoom": 18,
                        "fillColor": "#f59e0b44",
                        "lineType": "dashed",
                        "strokeColor": "#facc15",
                        "strokeWidth": 3,
                        "label": { "visible": true, "color": "#fde047", "fontSize": 13 }
                    },
                    "wfsLayerStyle": {
                        "visible": true,
                        "zIndex": 20,
                        "minZoom": 4,
                        "maxZoom": 18,
                        "fillColor": "#10b98144",
                        "lineType": "dashed",
                        "strokeColor": "#34d399",
                        "strokeWidth": 3,
                        "label": { "visible": true, "color": "#6ee7b7", "fontSize": 13 }
                    }
                }),
            )
        };

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(960.0, 640.0));
        let run_frame = |rt: &mut Map2dRuntime, layer: &LayerNode| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let textures = FxHashMap::default();
            paint_map2d_widget(
                rt,
                &ctx.layer_painter(egui::LayerId::background()),
                rect,
                layer,
                &textures,
                1.0,
                None,
                false,
                false,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            out.shapes
        };

        // Pass 1: Both custom GeoJSON and WFS URLs must be queued simultaneously.
        let _ = run_frame(&mut rt, &make_gis(serde_json::json!([])));
        let reqs = rt.drain_geo_requests();
        assert!(
            reqs.iter().any(|r| r == &format!("url:{geo_url}")),
            "custom geoJsonUrl must be requested, got {reqs:?}"
        );
        assert!(
            reqs.iter().any(|r| r == &format!("url:{wfs_url}")),
            "wfsUrl must be requested alongside geoJsonUrl, got {reqs:?}"
        );

        // Register both GeoJSON collections and render.
        rt.register_geojson(&format!("url:{geo_url}"), geo_sample)
            .expect("register custom geojson");
        rt.register_geojson(&format!("url:{wfs_url}"), wfs_sample)
            .expect("register wfs geojson");

        let count_colored_lines = |shapes: &[egui::epaint::ClippedShape], col: egui::Color32| {
            shapes
                .iter()
                .filter(|cs| match &cs.shape {
                    egui::Shape::LineSegment { stroke, .. } => stroke.color == col,
                    _ => false,
                })
                .count()
        };
        let has_label = |shapes: &[egui::epaint::ClippedShape], text: &str| {
            shapes.iter().any(|cs| match &cs.shape {
                egui::Shape::Text(t) => t.galley.text() == text,
                _ => false,
            })
        };

        let yellow = egui::Color32::from_rgb(0xfa, 0xcc, 0x15);
        let emerald = egui::Color32::from_rgb(0x34, 0xd3, 0x99);

        let shapes_both = run_frame(&mut rt, &make_gis(serde_json::json!([])));
        assert!(
            count_colored_lines(&shapes_both, yellow) >= 4,
            "GeoJSON dashed border must draw multiple yellow segments"
        );
        assert!(
            count_colored_lines(&shapes_both, emerald) >= 4,
            "WFS dashed border must draw multiple emerald segments simultaneously"
        );
        assert!(
            has_label(&shapes_both, "浙江测试区"),
            "GeoJSON label must render"
        );
        assert!(
            has_label(&shapes_both, "安徽测试区"),
            "WFS label must render"
        );

        // Hiding "wfs" must hide ONLY WFS while leaving Custom GeoJSON intact.
        let shapes_hide_wfs = run_frame(&mut rt, &make_gis(serde_json::json!(["wfs"])));
        assert!(
            count_colored_lines(&shapes_hide_wfs, yellow) >= 4,
            "hiding WFS must not hide Custom GeoJSON"
        );
        assert_eq!(
            count_colored_lines(&shapes_hide_wfs, emerald),
            0,
            "hiding WFS must suppress WFS borders"
        );

        // Hiding "custom-geojson" must hide ONLY Custom GeoJSON while leaving WFS intact.
        let shapes_hide_geo = run_frame(&mut rt, &make_gis(serde_json::json!(["custom-geojson"])));
        assert_eq!(
            count_colored_lines(&shapes_hide_geo, yellow),
            0,
            "hiding custom-geojson must suppress GeoJSON borders"
        );
        assert!(
            count_colored_lines(&shapes_hide_geo, emerald) >= 4,
            "hiding custom-geojson must not hide WFS"
        );
    }

    #[test]
    fn outline_deserializes_and_renders_isolated_breathing_bar_and_tooltip_fields() {
        let wc = WidgetConfig {
            content: Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "version": 2,
                        "regionScope": "china",
                        "outline": {
                            "showBase": true,
                            "showBreathing": true,
                            "breathingShowName": true,
                            "showBars": true,
                            "showTooltip": true,
                            "tooltip": { "enabled": true, "cycleTooltip": true },
                            "data": [{ "name": "浙江省", "adcode": "330000", "value": 88.0, "tooltip": "浙江备注" }],
                            "breathingData": [{ "name": "呼吸站A", "lonLat": [120.15, 30.28], "value": 64.0, "tooltip": "呼吸提示" }],
                            "barData": [{ "name": "柱状点B", "lonLat": [116.4, 39.9], "value": 120.0 }]
                        },
                        "markers": [{ "id": "m1", "name": "M1", "lon": 120.0, "lat": 30.0, "popupContent": "详情内容", "tooltip": "标记提示" }],
                        "flylines": [{ "id": "f1", "name": "F1", "from": [116.4, 39.9], "to": [120.15, 30.28], "tooltip": "飞线提示" }]
                    }
                })
                .to_string(),
            ),
            ..Default::default()
        };
        let cfg = WhaleMap2dConfig::from_widget_config(Some("map-china"), &wc);
        assert_eq!(cfg.outline.data.len(), 1);
        assert_eq!(cfg.outline.data[0].tooltip.as_deref(), Some("浙江备注"));
        assert_eq!(cfg.outline.breathing_data.len(), 1);
        assert_eq!(cfg.outline.breathing_data[0].name, "呼吸站A");
        assert_eq!(
            cfg.outline.breathing_data[0].tooltip.as_deref(),
            Some("呼吸提示")
        );
        assert_eq!(cfg.outline.bar_data.len(), 1);
        assert_eq!(cfg.outline.bar_data[0].name, "柱状点B");
        assert_eq!(cfg.markers[0].popup_content.as_deref(), Some("详情内容"));
        assert_eq!(cfg.markers[0].tooltip.as_deref(), Some("标记提示"));
        assert_eq!(cfg.flylines[0].tooltip.as_deref(), Some("飞线提示"));

        let mut rt = Map2dRuntime::new();
        let mini_geo = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "adcode": "330000", "name": "浙江省", "center": [120.15, 30.28] },
                    "geometry": { "type": "Polygon", "coordinates": [[[118.0, 27.0], [122.0, 27.0], [122.0, 31.5], [118.0, 31.5], [118.0, 27.0]]] }
                }
            ]
        }"#;
        rt.register_geojson("china", mini_geo).expect("geo");
        let layer = LayerNode {
            id: "map-iso".to_owned(),
            name: "map-iso".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-china".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: wc,
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let textures = FxHashMap::default();
        paint_map2d_widget(
            &mut rt,
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &layer,
            &textures,
            0.5,
            None,
            false,
            false,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let texts: Vec<String> = out
            .shapes
            .iter()
            .filter_map(|cs| match &cs.shape {
                egui::Shape::Text(t) => Some(t.galley.text().to_owned()),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|t| t.contains("呼吸站A")),
            "breathing layer must render isolated breathingData label '呼吸站A'; got {texts:?}"
        );
        assert!(
            texts.iter().any(|t| t.contains("浙江备注")),
            "outline tooltip card must render custom datum tooltip '浙江备注'; got {texts:?}"
        );
    }

    #[test]
    fn plotting_renders_marker_tooltip_popup_and_flyline_tooltip_on_hover_and_click() {
        let wc = WidgetConfig {
            content: Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "version": 2,
                        "regionScope": "china",
                        "theme": "darkblue",
                        "center": [116.4, 35.0],
                        "zoom": 5.0,
                        "markers": [{
                            "id": "m1",
                            "name": "枢纽站A",
                            "lon": 120.15,
                            "lat": 30.28,
                            "value": 88.0,
                            "popupContent": "<b>详情弹窗</b><br/>状态正常 &amp; 在线",
                            "tooltip": "标记悬浮提示"
                        }],
                        "flylines": [{
                            "id": "f1",
                            "name": "京杭航线",
                            "from": [116.4, 39.9],
                            "to": [120.15, 30.28],
                            "curvature": 0.0,
                            "lineStyle": "straight",
                            "tooltip": "飞线悬浮提示"
                        }]
                    }
                })
                .to_string(),
            ),
            ..Default::default()
        };
        let layer = LayerNode {
            id: "gis-tip-pop".to_owned(),
            name: "gis-tip-pop".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-darkblue".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: wc,
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let mut rt = Map2dRuntime::new();
        let textures = FxHashMap::default();
        let paint_texts =
            |rt: &mut Map2dRuntime, pointer: Option<Pos2>, clicked: bool| -> Vec<String> {
                let ctx = egui::Context::default();
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                paint_map2d_widget(
                    rt,
                    &ctx.layer_painter(egui::LayerId::background()),
                    rect,
                    &layer,
                    &textures,
                    0.5,
                    pointer,
                    clicked,
                    true,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                out.shapes
                    .iter()
                    .filter_map(|cs| match &cs.shape {
                        egui::Shape::Text(t) => Some(t.galley.text().to_owned()),
                        _ => None,
                    })
                    .collect()
            };

        // 1. Neutral pointer: initializes camera; neither tooltip nor popup renders.
        let idle = paint_texts(&mut rt, Some(egui::pos2(8.0, 8.0)), false);
        assert!(
            !idle.iter().any(|t| t.contains("标记悬浮提示")
                || t.contains("飞线悬浮提示")
                || t.contains("详情弹窗")),
            "idle frame must not render hover tooltips or unselected popup; got {idle:?}"
        );
        let cam = rt.layers["gis-tip-pop"].camera.expect("camera initialized");
        let marker_pt = cam.project(rect, 120.15, 30.28);
        let p0 = cam.project(rect, 116.4, 39.9);
        let p2 = cam.project(rect, 120.15, 30.28);
        let flyline_mid = egui::pos2((p0.x + p2.x) * 0.5, (p0.y + p2.y) * 0.5);

        // 2. Hover flyline midpoint: renders MapFlyline::tooltip.
        let fl_hover = paint_texts(&mut rt, Some(flyline_mid), false);
        assert!(
            fl_hover.iter().any(|t| t.contains("飞线悬浮提示")),
            "hovering flyline must render flyline tooltip; got {fl_hover:?}"
        );
        assert!(
            !fl_hover.iter().any(|t| t.contains("标记悬浮提示")),
            "hovering flyline must not render marker tooltip; got {fl_hover:?}"
        );

        // 3. Hover marker: renders MapMarker::tooltip (not yet clicked -> no popup).
        let mk_hover = paint_texts(&mut rt, Some(marker_pt), false);
        assert!(
            mk_hover.iter().any(|t| t.contains("标记悬浮提示")),
            "hovering marker must render marker tooltip; got {mk_hover:?}"
        );
        assert!(
            !mk_hover.iter().any(|t| t.contains("详情弹窗")),
            "unselected hovered marker must not render popup_content; got {mk_hover:?}"
        );

        // 4. Click marker: immediately renders sanitized MapMarker::popup_content and selects marker.
        let mk_click = paint_texts(&mut rt, Some(marker_pt), true);
        assert!(
            mk_click
                .iter()
                .any(|t| t.contains("详情弹窗") && t.contains("状态正常 & 在线")),
            "clicking marker must render sanitized popup_content; got {mk_click:?}"
        );
        assert!(
            !mk_click.iter().any(|t| t.contains("<b>")),
            "popup_content HTML tags must be sanitized; got {mk_click:?}"
        );

        // 5. Subsequent frame with pointer away keeps popup_content visible for selected marker.
        let mk_selected = paint_texts(&mut rt, Some(egui::pos2(8.0, 8.0)), false);
        assert!(
            mk_selected.iter().any(|t| t.contains("详情弹窗")),
            "selected marker popup_content must persist on subsequent frames; got {mk_selected:?}"
        );
        assert!(
            !mk_selected.iter().any(|t| t.contains("标记悬浮提示")),
            "hover tooltip must disappear once pointer leaves marker; got {mk_selected:?}"
        );

        // 6. Clicking empty map space dismisses selected marker popup.
        let _ = paint_texts(&mut rt, Some(egui::pos2(8.0, 8.0)), true);
        let dismissed = paint_texts(&mut rt, Some(egui::pos2(8.0, 8.0)), false);
        assert!(
            !dismissed.iter().any(|t| t.contains("详情弹窗")),
            "clicking empty space must dismiss selected marker popup; got {dismissed:?}"
        );

        // 7. Sanitizer edge cases: unclosed '<', line breaks, entities, whitespace.
        assert_eq!(
            plotting::sanitize_overlay_text("x < 5 &amp; y > 2"),
            "x < 5 & y > 2"
        );
        assert_eq!(
            plotting::sanitize_overlay_text("<b>A</b><br/><i>B</i>"),
            "A\nB"
        );
        assert_eq!(plotting::sanitize_overlay_text("   "), "");

        // 8. Outline map (`map-china`) with showMarkers + showFlylines also renders tooltips & popups.
        let outline_wc = WidgetConfig {
            content: Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "version": 2,
                        "regionScope": "china",
                        "outline": {
                            "showBase": true,
                            "showMarkers": true,
                            "showFlylines": true,
                            "showTooltip": false
                        },
                        "markers": [{
                            "id": "om1",
                            "name": "轮廓点A",
                            "lon": 120.15,
                            "lat": 30.28,
                            "popupContent": "轮廓弹窗内容",
                            "tooltip": "轮廓标记提示"
                        }],
                        "flylines": [{
                            "id": "of1",
                            "name": "轮廓航线",
                            "from": [116.4, 39.9],
                            "to": [120.15, 30.28],
                            "curvature": 0.0,
                            "lineStyle": "straight",
                            "tooltip": "轮廓飞线提示"
                        }]
                    }
                })
                .to_string(),
            ),
            ..Default::default()
        };
        let outline_layer = LayerNode {
            id: "outline-tip-pop".to_owned(),
            name: "outline-tip-pop".to_owned(),
            preset_id: Some("map-china".to_owned()),
            widget_config: outline_wc,
            ..layer.clone()
        };
        let mut rt_out = Map2dRuntime::new();
        let paint_outline_texts =
            |rt: &mut Map2dRuntime, pointer: Option<Pos2>, clicked: bool| -> Vec<String> {
                let ctx = egui::Context::default();
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                paint_map2d_widget(
                    rt,
                    &ctx.layer_painter(egui::LayerId::background()),
                    rect,
                    &outline_layer,
                    &textures,
                    0.5,
                    pointer,
                    clicked,
                    true,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                out.shapes
                    .iter()
                    .filter_map(|cs| match &cs.shape {
                        egui::Shape::Text(t) => Some(t.galley.text().to_owned()),
                        _ => None,
                    })
                    .collect()
            };
        let _ = paint_outline_texts(&mut rt_out, Some(egui::pos2(8.0, 8.0)), false);
        let ocam = rt_out.layers["outline-tip-pop"]
            .camera
            .expect("outline cam");
        let om_pt = ocam.project(rect, 120.15, 30.28);
        let op0 = ocam.project(rect, 116.4, 39.9);
        let of_mid = egui::pos2((op0.x + om_pt.x) * 0.5, (op0.y + om_pt.y) * 0.5);
        let of_texts = paint_outline_texts(&mut rt_out, Some(of_mid), false);
        assert!(
            of_texts.iter().any(|t| t.contains("轮廓飞线提示")),
            "outline map must render flyline tooltip on hover; got {of_texts:?}"
        );
        let om_click = paint_outline_texts(&mut rt_out, Some(om_pt), true);
        assert!(
            om_click.iter().any(|t| t.contains("轮廓标记提示"))
                && om_click.iter().any(|t| t.contains("轮廓弹窗内容")),
            "outline map must render marker tooltip & popup on click; got {om_click:?}"
        );
    }

    #[test]
    fn weather_samples_and_point_uv_json_drive_wind_field_and_weather_overlays() {
        // 1. Point-sample JSON emitted by whaleMap2dRuntime.ts parses cleanly into WindUvGrid.
        let single_pt_json = r#"[{"lon":120.2,"lat":30.3,"u":4.0,"v":-2.0}]"#;
        let single_grid = wind_field::WindUvGrid::from_json(single_pt_json)
            .expect("single-point UV JSON array must parse");
        let (u1, v1) = single_grid.sample_uv(120.2, 30.3);
        assert!(
            (u1 - 4.0).abs() < 1e-3 && (v1 + 2.0).abs() < 1e-3,
            "got ({u1}, {v1})"
        );

        let multi_pt_json = r#"[
            {"lon":110.0,"lat":30.0,"u":12.0,"v":0.0},
            {"lon":122.0,"lat":30.0,"u":-12.0,"v":0.0}
        ]"#;
        let multi_grid = wind_field::WindUvGrid::from_json(multi_pt_json)
            .expect("multi-point UV JSON array must parse");
        let (u_west, _) = multi_grid.sample_uv(110.0, 30.0);
        let (u_east, _) = multi_grid.sample_uv(122.0, 30.0);
        assert!(
            u_west > 6.0 && u_east < -6.0,
            "expected opposite winds: west={u_west}, east={u_east}"
        );

        // 2. weatherSamples drives wind advection even when windFieldUvJson is absent.
        let samples = vec![
            WeatherSample {
                lon: 112.0,
                lat: 32.0,
                value: Some(15.0),
                u: Some(10.0),
                v: Some(0.0),
                raw: None,
            },
            WeatherSample {
                lon: 120.0,
                lat: 32.0,
                value: Some(95.0),
                u: Some(10.0),
                v: Some(0.0),
                raw: None,
            },
        ];
        let mut wf = wind_field::WindFieldState::default();
        let bounds = GeoBounds {
            min_lon: 108.0,
            max_lon: 124.0,
            min_lat: 28.0,
            max_lat: 36.0,
        };
        wf.step_with_samples(bounds, 24, 1.0, 0.05, None, &samples);
        wf.step_with_samples(bounds, 24, 1.0, 0.05, None, &samples);
        let eastward = wf
            .particles()
            .iter()
            .filter(|p| {
                p.trail.len() >= 2 && p.trail.back().unwrap()[0] > p.trail.front().unwrap()[0]
            })
            .count();
        assert!(
            eastward >= 18,
            "weatherSamples (u=+10, v=0) must advect particles eastward; got {eastward}/{}",
            wf.particles().len()
        );

        // 3. weatherSamples drives scalar weather field (high station > low station).
        let low_val = weather::sample_weather_field_with_samples(112.0, 32.0, 0.0, 1.0, &samples);
        let high_val = weather::sample_weather_field_with_samples(120.0, 32.0, 0.0, 1.0, &samples);
        assert!(
            high_val > low_val + 0.3,
            "weatherSamples scalar field must peak at high station: high={high_val}, low={low_val}"
        );

        // 4. Full GIS paint deserializes weatherSamples from JSON and renders data-bound isolines + heatmap.
        let wc = WidgetConfig {
            content: Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "version": 2,
                        "regionScope": "china",
                        "center": [116.0, 32.0],
                        "zoom": 5.0,
                        "windFieldEnabled": true,
                        "weatherHeatmap": { "enabled": true, "opacity": 0.7 },
                        "weatherIsoline": { "enabled": true, "showLabels": true, "levels": 6 },
                        "weatherSamples": [
                            { "lon": 112.0, "lat": 32.0, "value": 15.0, "u": 6.0, "v": 2.0 },
                            { "lon": 120.0, "lat": 32.0, "value": 95.0, "u": 6.0, "v": 2.0 }
                        ]
                    }
                })
                .to_string(),
            ),
            ..Default::default()
        };
        let cfg = WhaleMap2dConfig::from_widget_config(Some("map-gis-darkblue"), &wc);
        assert_eq!(cfg.weather_samples.len(), 2);
        assert_eq!(cfg.weather_samples[1].value, Some(95.0));

        let layer = LayerNode {
            id: "gis-weather-samples".to_owned(),
            name: "gis-weather-samples".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-gis-darkblue".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: wc,
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let mut rt = Map2dRuntime::new();
        let textures = FxHashMap::default();
        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        paint_map2d_widget(
            &mut rt,
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &layer,
            &textures,
            0.5,
            None,
            false,
            false,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let texts: Vec<String> = out
            .shapes
            .iter()
            .filter_map(|cs| match &cs.shape {
                egui::Shape::Text(t) => Some(t.galley.text().to_owned()),
                _ => None,
            })
            .collect();
        let has_data_iso = texts.iter().any(|t| {
            !t.contains("hPa") && t.parse::<f64>().is_ok_and(|n| (15.0..=95.0).contains(&n))
        });
        assert!(
            has_data_iso,
            "data-bound weatherSamples isolines must render numeric labels in 15..=95 (not synthetic hPa); got {texts:?}"
        );
    }

    #[test]
    fn outline_plotting_tooltip_suppresses_overlapping_region_tooltip_and_outside_clicks_preserve_popup()
     {
        let mini_geo = r#"{
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": { "adcode": "330000", "name": "浙江省", "center": [120.15, 30.28] },
                    "geometry": { "type": "Polygon", "coordinates": [[[118.0, 27.0], [122.5, 27.0], [122.5, 31.8], [118.0, 31.8], [118.0, 27.0]]] }
                }
            ]
        }"#;
        let wc = WidgetConfig {
            content: Some(
                serde_json::json!({
                    "__whaleMap2d": {
                        "version": 2,
                        "regionScope": "china",
                        "outline": {
                            "showBase": true,
                            "showMarkers": true,
                            "showFlylines": true,
                            "showTooltip": true,
                            "tooltip": { "enabled": true },
                            "data": [{ "name": "浙江省", "adcode": "330000", "value": 88.0, "tooltip": "浙江备注" }]
                        },
                        "markers": [{
                            "id": "om1",
                            "name": "枢纽点A",
                            "lon": 120.15,
                            "lat": 30.28,
                            "popupContent": "枢纽弹窗正文",
                            "tooltip": "标记悬浮提示"
                        }],
                        "flylines": [{
                            "id": "of1",
                            "name": "浙江航线",
                            "from": [118.8, 28.0],
                            "to": [121.8, 31.0],
                            "curvature": 0.0,
                            "lineStyle": "straight",
                            "tooltip": "飞线悬浮提示"
                        }]
                    }
                })
                .to_string(),
            ),
            ..Default::default()
        };
        let layer = LayerNode {
            id: "outline-overlap-guard".to_owned(),
            name: "outline-overlap-guard".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Map,
            preset_id: Some("map-china".to_owned()),
            center: [0.0, 0.0, 0.0],
            size: [640.0, 420.0, 1.0],
            color: [0.1, 0.2, 0.3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: wc,
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(640.0, 420.0));
        let mut rt = Map2dRuntime::new();
        rt.register_geojson("china", mini_geo).expect("geo");
        let textures = FxHashMap::default();
        let run_texts =
            |rt: &mut Map2dRuntime, pointer: Option<Pos2>, clicked: bool| -> Vec<String> {
                let ctx = egui::Context::default();
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                paint_map2d_widget(
                    rt,
                    &ctx.layer_painter(egui::LayerId::background()),
                    rect,
                    &layer,
                    &textures,
                    0.5,
                    pointer,
                    clicked,
                    true,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                out.shapes
                    .iter()
                    .filter_map(|cs| match &cs.shape {
                        egui::Shape::Text(t) => Some(t.galley.text().to_owned()),
                        _ => None,
                    })
                    .collect()
            };

        let _ = run_texts(&mut rt, None, false);
        let cam = rt.layers["outline-overlap-guard"].camera.expect("cam");
        let mk_pt = cam.project(rect, 120.15, 30.28);
        let fl_pt = cam.project(rect, 119.4, 28.6);
        let region_only_pt = cam.project(rect, 118.4, 31.2);

        // 1. Hovering region away from marker/flyline renders province tooltip ("浙江备注").
        let reg_texts = run_texts(&mut rt, Some(region_only_pt), false);
        assert!(
            reg_texts.iter().any(|t| t.contains("浙江备注")),
            "hovering province away from plotting items must render region tooltip; got {reg_texts:?}"
        );

        // 2. Hovering marker inside province renders marker tooltip and suppresses province tooltip.
        let mk_texts = run_texts(&mut rt, Some(mk_pt), false);
        assert!(
            mk_texts.iter().any(|t| t.contains("标记悬浮提示")),
            "hovering marker must render marker tooltip; got {mk_texts:?}"
        );
        assert!(
            !mk_texts.iter().any(|t| t.contains("浙江备注")),
            "marker hover tooltip must suppress overlapping province tooltip; got {mk_texts:?}"
        );

        // 3. Hovering flyline inside province renders flyline tooltip and suppresses province tooltip.
        let fl_texts = run_texts(&mut rt, Some(fl_pt), false);
        assert!(
            fl_texts.iter().any(|t| t.contains("飞线悬浮提示")),
            "hovering flyline must render flyline tooltip; got {fl_texts:?}"
        );
        assert!(
            !fl_texts.iter().any(|t| t.contains("浙江备注")),
            "flyline hover tooltip must suppress overlapping province tooltip; got {fl_texts:?}"
        );

        // 4. Click marker to open popup, then click OUTSIDE rect: popup MUST remain open!
        let _ = run_texts(&mut rt, Some(mk_pt), true);
        let _ = run_texts(&mut rt, Some(egui::pos2(-50.0, -50.0)), true);
        let still_open = run_texts(&mut rt, Some(egui::pos2(-50.0, -50.0)), false);
        assert!(
            still_open.iter().any(|t| t.contains("枢纽弹窗正文")),
            "clicking outside map rect must not dismiss selected marker popup; got {still_open:?}"
        );

        // 5. Clicking inside map rect away from marker dismisses popup cleanly.
        let _ = run_texts(&mut rt, Some(egui::pos2(8.0, 8.0)), true);
        let closed = run_texts(&mut rt, Some(egui::pos2(8.0, 8.0)), false);
        assert!(
            !closed.iter().any(|t| t.contains("枢纽弹窗正文")),
            "clicking empty map space inside rect must dismiss marker popup; got {closed:?}"
        );

        // 6. Wind UV point grid boundary safety & invalid-JSON fallback caching.
        assert!(
            wind_field::WindUvGrid::from_uv_points(&[(182.0, 30.0, 5.0, 0.0)]).is_none(),
            "out-of-range lon > 180 must be rejected"
        );
        let polar = wind_field::WindUvGrid::from_uv_points(&[(180.0, 90.0, 3.0, -1.0)])
            .expect("boundary lon=180, lat=90 must clamp cleanly");
        let (pu, pv) = polar.sample_uv(180.0, 85.0);
        assert!(
            pu.is_finite() && pv.is_finite() && (pu - 3.0).abs() < 1e-3 && (pv + 1.0).abs() < 1e-3
        );

        let fallback_samples = vec![WeatherSample {
            lon: 118.0,
            lat: 30.0,
            value: Some(12.0),
            u: Some(9.0),
            v: Some(0.0),
            raw: None,
        }];
        let mut wf = wind_field::WindFieldState::default();
        let bounds = GeoBounds {
            min_lon: 110.0,
            max_lon: 125.0,
            min_lat: 25.0,
            max_lat: 35.0,
        };
        for _ in 0..3 {
            wf.step_with_samples(
                bounds,
                20,
                1.0,
                0.05,
                Some("{invalid_json"),
                &fallback_samples,
            );
        }
        let eastward = wf
            .particles()
            .iter()
            .filter(|p| {
                p.trail.len() >= 2 && p.trail.back().unwrap()[0] > p.trail.front().unwrap()[0]
            })
            .count();
        assert!(
            eastward >= 15,
            "invalid custom UV JSON must fall back cleanly to weatherSamples; got {eastward}"
        );
    }
}
