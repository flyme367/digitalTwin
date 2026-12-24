//! Serde configuration schema for ShanHaiBi 2D GIS maps (`__whaleMap2d` v1 & v2 envelope)
//! and 4 outline maps (`map-china`, `map-world`, `map-usa`, `map-custom`).

use digitaltwin_scene::WidgetConfig;
use serde::{Deserialize, Serialize};

/// Canonical 7 ShanHaiBi GIS tile map themes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MapTheme {
    /// Satellite remote-sensing imagery (`map-gis-satellite`).
    Satellite,
    /// Standard light electronic vector map (`map-gis`).
    #[serde(alias = "vector", alias = "streets")]
    Basic,
    /// Dark gold command-center theme (`map-gis-blackgold`).
    #[serde(alias = "black-gold")]
    BlackGold,
    /// Blue-black night twin theme (`map-gis-blueblack`).
    #[serde(alias = "blue-black")]
    BlueBlack,
    /// Grass-green ecological theme (`map-gis-grassgreen`).
    #[serde(alias = "grass-green")]
    GrassGreen,
    /// Crisp light-blue theme (`map-gis-lightblue`).
    #[serde(alias = "light-blue")]
    LightBlue,
    /// ShanHaiBi flagship deep-blue night theme (`map-gis-darkblue`).
    #[default]
    #[serde(alias = "dark-blue")]
    DarkBlue,
}

impl MapTheme {
    /// Infers the default theme from a component `preset_id`.
    #[must_use]
    pub fn from_preset(preset_id: Option<&str>) -> Self {
        match preset_id.unwrap_or("") {
            "map-gis-satellite" => Self::Satellite,
            "map-gis" | "map-gis-vector" => Self::Basic,
            "map-gis-blackgold" => Self::BlackGold,
            "map-gis-blueblack" => Self::BlueBlack,
            "map-gis-grassgreen" => Self::GrassGreen,
            "map-gis-lightblue" => Self::LightBlue,
            "map-gis-darkblue" => Self::DarkBlue,
            _ => Self::DarkBlue,
        }
    }

    /// Parses a theme string (case-insensitive, supports preset aliases).
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "satellite" | "map-gis-satellite" => Some(Self::Satellite),
            "basic" | "streets" | "vector" | "map-gis" | "map-gis-vector" => Some(Self::Basic),
            "blackgold" | "black-gold" | "map-gis-blackgold" => Some(Self::BlackGold),
            "blueblack" | "blue-black" | "dark" | "map-gis-blueblack" => Some(Self::BlueBlack),
            "grassgreen" | "grass-green" | "map-gis-grassgreen" => Some(Self::GrassGreen),
            "lightblue" | "light-blue" | "map-gis-lightblue" => Some(Self::LightBlue),
            "darkblue" | "dark-blue" | "map-gis-darkblue" => Some(Self::DarkBlue),
            _ => None,
        }
    }

    /// Returns the backend `/api/map2d/tile/{preset}` slug for this theme.
    #[must_use]
    pub const fn api_slug(self) -> &'static str {
        match self {
            Self::Satellite => "satellite",
            Self::Basic => "basic",
            Self::BlackGold => "blackgold",
            Self::BlueBlack => "blueblack",
            Self::GrassGreen => "grassgreen",
            Self::LightBlue => "lightblue",
            Self::DarkBlue => "darkblue",
        }
    }

    /// Whether this theme uses dark base imagery.
    #[must_use]
    pub const fn is_dark(self) -> bool {
        matches!(
            self,
            Self::Satellite | Self::BlackGold | Self::BlueBlack | Self::GrassGreen | Self::DarkBlue
        )
    }
}

/// Supported raster/vector imagery service protocols.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum ImageryProtocol {
    /// Same-origin Axum `/api/map2d/tile/{preset}/{z}/{x}/{y}` proxy.
    #[default]
    Default,
    /// China TianDiTu WMTS (`vec_w`, `img_w`, `ter_w`, `cva_w`, `cia_w` + `tk`).
    TiandituWmts,
    /// Mapbox styles / MVT rasterized tiles (`accessToken` + `styleUrl`).
    MapboxMvt,
    /// Custom XYZ / TMS URL template supporting `{z}`, `{x}`, `{y}`, `{-y}`, `{token}`.
    UrlTemplate,
    /// ArcGIS REST MapServer export/tile endpoint.
    Arcgis,
    /// SuperMap REST tile endpoint.
    Supermap,
    /// OGC WMS GetMap endpoint.
    Wms,
}

/// 2D geographic projection mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectionMode {
    /// Spherical Web Mercator (`EPSG:3857`, clamped to `±85.05112878°`).
    #[default]
    WebMercator,
    /// Equirectangular Plate Carrée (`EPSG:4326`).
    PlateCarree,
}

/// Administrative drill-down tile masking modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum TileMaskMode {
    /// Render all visible map tiles across the viewport.
    #[default]
    Full,
    /// Darken tiles outside the active province/city contour using an inverted `earcutr` mask.
    DimOutside,
    /// Hide tiles outside the active province/city contour completely.
    ClipInside,
}

impl TileMaskMode {
    /// Parses a mask mode slug.
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "full" | "all" => Some(Self::Full),
            "dim-outside" | "dim" | "mask" => Some(Self::DimOutside),
            "clip-inside" | "clip" | "inside" => Some(Self::ClipInside),
            _ => None,
        }
    }
}

/// Geographic region scope for basemap & outline maps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum RegionScope {
    /// China (`100000` + 34 provinces + 495 cities/districts).
    #[default]
    China,
    /// World countries (`ne_110m_admin_0_countries.geojson`).
    World,
    /// United States (`us-states.geojson`).
    Usa,
    /// User-supplied GeoJSON polygons.
    Custom,
}

impl RegionScope {
    /// Infers scope from a preset identifier.
    #[must_use]
    pub fn from_preset(preset_id: Option<&str>) -> Self {
        match preset_id.unwrap_or("") {
            p if p.starts_with("map-world") => Self::World,
            "map-usa" => Self::Usa,
            "map-custom" => Self::Custom,
            _ => Self::China,
        }
    }

    /// Canonical backend `/api/map2d/geo/{scope}` slug.
    #[must_use]
    pub const fn api_slug(self) -> &'static str {
        match self {
            Self::China => "china",
            Self::World => "world",
            Self::Usa => "usa",
            Self::Custom => "china",
        }
    }
}

/// 8-field ShanHaiBi `地图滤镜` applied directly in Rust to raster tile RGBA pixels.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MapFilter {
    /// Master enable switch.
    pub enabled: bool,
    /// Grayscale percentage (`0..=100`).
    pub grayscale: f32,
    /// Invert percentage (`0..=100`).
    pub invert: f32,
    /// Sepia percentage (`0..=100`).
    pub sepia: f32,
    /// Hue rotation in degrees (`-180..=180` or `0..=360`).
    pub hue_rotate: f32,
    /// Saturation multiplier (`0..=300`, `100` = neutral).
    pub saturate: f32,
    /// Linear brightness multiplier (`0..=300`, `100` = neutral).
    pub brightness: f32,
    /// Contrast multiplier (`0..=300`, `100` = neutral).
    pub contrast: f32,
}

impl Default for MapFilter {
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

/// Active measurement tool mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum MeasureMode {
    /// No active measurement tool.
    #[default]
    None,
    /// Two-point and multi-point geodesic distance.
    Distance,
    /// Geodesic spherical polygon area.
    Area,
    /// Geographic longitude/latitude coordinate picker.
    Coordinate,
}

/// Measurement styling and point coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MeasureConfig {
    /// Active measurement mode.
    pub mode: MeasureMode,
    /// Control points in `[lon, lat]`.
    pub points: Vec<[f64; 2]>,
    /// Whether measurements render on the map.
    pub visible: bool,
    /// Stroke width in logical pixels.
    pub line_width: f32,
    /// Stroke color (CSS hex or `rgba(...)`).
    pub line_color: String,
    /// Whether vertices display dot markers.
    pub show_points: bool,
    /// Vertex radius in logical pixels.
    pub point_size: f32,
    /// Vertex fill color.
    pub point_color: String,
    /// Area fill color.
    pub area_fill_color: String,
    /// Label font size.
    pub font_size: f32,
    /// Label text color.
    pub text_color: String,
    /// Label background color.
    pub bg_color: String,
    /// Label offset `[dx, dy]`.
    pub offset: [f32; 2],
}

impl Default for MeasureConfig {
    fn default() -> Self {
        Self {
            mode: MeasureMode::None,
            points: Vec::new(),
            visible: true,
            line_width: 2.5,
            line_color: "#38bdf8".to_owned(),
            show_points: true,
            point_size: 4.5,
            point_color: "#facc15".to_owned(),
            area_fill_color: "rgba(56, 189, 248, 0.22)".to_owned(),
            font_size: 11.0,
            text_color: "#f8fafc".to_owned(),
            bg_color: "rgba(15, 23, 42, 0.88)".to_owned(),
            offset: [0.0, -14.0],
        }
    }
}

/// Spatial marker point item (supports 3-state styling & clustering).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MapMarker {
    /// Stable marker identifier.
    pub id: String,
    /// Display label.
    pub name: String,
    /// Longitude in degrees.
    pub lon: f64,
    /// Latitude in degrees.
    pub lat: f64,
    /// Optional numeric metric.
    pub value: Option<f64>,
    /// Optional hex color override.
    pub color: Option<String>,
    /// Optional hover color override.
    pub hover_color: Option<String>,
    /// Optional selected color override.
    pub selected_color: Option<String>,
    /// Marker visual shape (`pin`, `circle`, `hex`, `diamond`, `pulse`).
    pub shape: Option<String>,
    /// Icon size multiplier (`1.0` default).
    pub size: Option<f32>,
    /// Optional local POI icon URL under `/kits/map2d/icons/poi/...`.
    pub icon_url: Option<String>,
    /// Linked popup panel layer ID.
    pub popup_layer_id: Option<String>,
    /// Data-bound popup content string (`markerPopupField`).
    pub popup_content: Option<String>,
    /// Data-bound hover tooltip string (`markerTooltipField`).
    pub tooltip: Option<String>,
    /// Optional marker group ID.
    pub group_id: Option<String>,
    /// Optional region adcode used for hide-outside-region filtering.
    pub adcode: Option<String>,
}

/// Flyline arc item.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MapFlyline {
    /// Stable flyline identifier.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Origin `[lon, lat]`.
    pub from: [f64; 2],
    /// Destination `[lon, lat]`.
    pub to: [f64; 2],
    /// Stroke / comet color.
    pub color: Option<String>,
    /// Arc curvature (`0.0` = straight, `0.25` default curve).
    pub curvature: Option<f32>,
    /// Animation speed multiplier (`1.0` default).
    pub speed: Option<f32>,
    /// Stroke width.
    pub width: Option<f32>,
    /// Line stroke type (`"solid"` | `"dashed"`).
    pub line_type: Option<String>,
    /// Line geometry style (`"curve"` | `"straight"`).
    pub line_style: Option<String>,
    /// Whether the comet animation plays (`true` by default).
    pub animate: Option<bool>,
    /// Extra glow trail enabled (for `飞线轨迹`).
    pub trail_glow: Option<bool>,
    /// Whether flyline label renders at midpoint.
    pub show_label: Option<bool>,
    /// Linked popup layer ID.
    pub popup_layer_id: Option<String>,
    /// Data-bound hover tooltip string (`flylineTooltipField`).
    pub tooltip: Option<String>,
}

/// Styled polyline / route item supporting stripe & arrow flow animations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MapPolyline {
    /// Stable line identifier.
    pub id: String,
    /// Display label.
    pub name: String,
    /// Ordered vertices `[lon, lat]`.
    pub points: Vec<[f64; 2]>,
    /// Stroke color.
    pub color: Option<String>,
    /// Stroke width in logical pixels.
    pub width: Option<f32>,
    /// Line pattern: `"solid"`, `"dashed"`, `"stripe"`, `"arrow"`.
    pub pattern: Option<String>,
    /// Line stroke type (`"solid"` | `"dashed"`).
    pub line_type: Option<String>,
    /// Dashed segment length in pixels.
    pub dash_length: Option<f32>,
    /// Dashed gap length in pixels.
    pub dash_gap: Option<f32>,
    /// Pattern overlay preset (`"none"`, `"glow"`, `"arrow1"`, `"arrow2"`, `"arrow3"`, `"custom"`).
    pub pattern_style: Option<String>,
    /// Whether line label renders.
    pub show_label: Option<bool>,
    /// Flow animation speed multiplier.
    pub speed: Option<f32>,
}

/// Geometric circle or polygon graphic item.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MapShape {
    /// Stable shape identifier.
    pub id: String,
    /// Display label.
    pub name: String,
    /// Shape type (`"circle"` or `"polygon"`).
    pub kind: String,
    /// Center `[lon, lat]` (for circles).
    pub center: Option<[f64; 2]>,
    /// Radius in kilometers (for circles).
    pub radius_km: Option<f64>,
    /// Vertices `[lon, lat]` (for polygons).
    pub points: Vec<[f64; 2]>,
    /// Fill color.
    pub fill_color: Option<String>,
    /// Stroke color.
    pub stroke_color: Option<String>,
    /// Stroke width.
    pub stroke_width: Option<f32>,
    /// Stroke type (`"solid"` | `"dashed"`).
    pub line_type: Option<String>,
    /// Whether label renders inside shape.
    pub show_label: Option<bool>,
}

/// 9 tactical military symbology kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum MilitaryPlotKind {
    /// Straight tactical arrow (2 points).
    #[default]
    StraightArrow,
    /// Double pincer arrow (3–4 points).
    DoubleArrow,
    /// Curved attack arrow (2+ points).
    AttackArrow,
    /// Swallow-tail attack arrow (2+ points).
    AttackArrowSwallow,
    /// Diagonal/bent arrow (2+ points).
    DiagonalArrow,
    /// Squad combat arrow (2+ points).
    SquadCombat,
    /// Assault direction arrow (2 points).
    AssaultDirection,
    /// Tactical sector / wedge (3 points).
    Sector,
    /// Gathering place smooth blob (3+ points).
    GatheringPlace,
}

/// Military tactical plotting overlay item.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MilitaryPlotItem {
    /// Stable identifier.
    pub id: String,
    /// Display label.
    pub name: String,
    /// Tactical symbol geometry type.
    pub kind: MilitaryPlotKind,
    /// Control points in `[lon, lat]`.
    pub points: Vec<[f64; 2]>,
    /// Fill color.
    pub fill_color: Option<String>,
    /// Stroke color.
    pub stroke_color: Option<String>,
    /// Stroke width.
    pub stroke_width: Option<f32>,
    /// Optional pulse animation.
    pub animate: bool,
}

/// Weighted heatmap sample point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HeatPoint {
    /// Longitude in degrees.
    pub lon: f64,
    /// Latitude in degrees.
    pub lat: f64,
    /// Relative intensity (`0..=100`).
    pub value: f64,
}

/// Data-bound meteorological observation sample hydrated from `weatherDataField`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WeatherSample {
    /// Longitude in degrees.
    pub lon: f64,
    /// Latitude in degrees.
    pub lat: f64,
    /// Optional scalar metric (e.g. pressure, temperature, rainfall, wind speed).
    pub value: Option<f64>,
    /// Optional zonal (eastward) wind vector component `u`.
    pub u: Option<f64>,
    /// Optional meridional (northward) wind vector component `v`.
    pub v: Option<f64>,
    /// Optional raw textual observation.
    pub raw: Option<String>,
}

/// Path animation attached to a marker or route.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PathAnimationItem {
    /// Stable identifier.
    pub id: String,
    /// Display label.
    pub name: String,
    /// Ordered trajectory vertices `[lon, lat]`.
    pub points: Vec<[f64; 2]>,
    /// Whether to draw the underlying trajectory path.
    pub show_track: bool,
    /// Whether the animation loops continuously.
    pub loop_play: bool,
    /// Travel speed multiplier (`1.0` default).
    pub speed: f32,
    /// Track stroke color.
    pub color: Option<String>,
}

/// Clustering threshold style tier (`maxCount` grading).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClusterTier {
    /// Upper bound for this tier (`u32::MAX` for open-ended).
    pub max_count: u32,
    /// Badge fill color.
    pub color: String,
    /// Badge radius in logical pixels.
    pub radius: f32,
}

impl Default for ClusterTier {
    fn default() -> Self {
        Self {
            max_count: 10,
            color: "#38bdf8".to_owned(),
            radius: 16.0,
        }
    }
}

/// Saved camera view preset for 2D WhaleMap.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CameraViewPreset2d {
    /// Preset ID.
    pub id: String,
    /// User-visible name.
    pub name: String,
    /// Center `[lon, lat]`.
    pub center: [f64; 2],
    /// Zoom level.
    pub zoom: f64,
    /// Whether this preset is the initial boot view.
    pub is_default: bool,
}

/// Multi-range choropleth style bucket for region fills/borders.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChoroplethRange {
    /// Lower bound (inclusive); `None` represents `-∞`.
    pub min: Option<f64>,
    /// Upper bound (inclusive); `None` represents `+∞`.
    pub max: Option<f64>,
    /// Region fill color.
    pub fill_color: String,
    /// Region border color.
    pub border_color: Option<String>,
    /// Border stroke width.
    pub border_width: Option<f32>,
    /// Label text color.
    pub text_color: Option<String>,
}

/// Outline map data row for choropleth, breathing dot, bar column, heat, route, flyline, marker layers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlineRegionDatum {
    /// Region name or adcode key.
    pub name: String,
    /// Optional 6-digit adcode.
    pub adcode: Option<String>,
    /// Optional metric value.
    pub value: f64,
    /// Optional explicit `[lon, lat]`.
    pub lon_lat: Option<[f64; 2]>,
    /// Optional custom tooltip text (`baseTooltipField` / `breathingTooltipField`).
    pub tooltip: Option<String>,
}

/// Outline map legend configuration (`图例`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlineLegendConfig {
    /// Whether the color-ramp legend renders.
    pub enabled: bool,
    /// Legend mode (`"plain"` | `"scroll"`).
    #[serde(rename = "type")]
    pub legend_type: String,
    /// Anchor position (`"top-left"`, `"top-center"`, `"top-right"`, `"bottom-left"`, `"bottom-center"`, `"bottom-right"`).
    pub position: String,
    /// Legend item spacing px.
    pub item_gap: f32,
    /// Legend text font size.
    pub font_size: f32,
    /// Legend text color.
    pub text_color: String,
    /// Swatch icon shape (`"default"`, `"rect"`, `"circle"`, `"roundRect"`, `"triangle"`, `"diamond"`).
    pub icon_shape: String,
    /// Swatch icon size px.
    pub icon_size: f32,
    /// Optional legend outer glow CSS color.
    pub glow_color: String,
    /// Legend outer glow blur px.
    pub glow_blur: f32,
}

impl Default for OutlineLegendConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            legend_type: "plain".to_owned(),
            position: "top-right".to_owned(),
            item_gap: 10.0,
            font_size: 10.5,
            text_color: "#e2f1ff".to_owned(),
            icon_shape: "rect".to_owned(),
            icon_size: 12.0,
            glow_color: String::new(),
            glow_blur: 0.0,
        }
    }
}

/// Outline map hover tooltip styling (`提示信息`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlineTooltipConfig {
    /// Master enable switch.
    pub enabled: bool,
    /// Background fill color.
    pub bg_color: String,
    /// Horizontal padding in px.
    pub padding_x: f32,
    /// Vertical padding in px.
    pub padding_y: f32,
    /// Border radius in px.
    pub border_radius: f32,
    /// Data format (`"number"` | `"percent"`).
    pub data_format: String,
    /// Whether numeric values use thousand separators.
    pub thousand_separator: bool,
    /// Decimal places for numeric values.
    pub decimal_places: usize,
    /// Region name text color.
    pub name_color: String,
    /// Region name font size.
    pub name_font_size: f32,
    /// Value text color.
    pub value_color: String,
    /// Whether tooltip title renders.
    pub show_title: bool,
    /// Optional tooltip header text.
    pub title_text: String,
    /// Whether tooltip auto-cycles through regions.
    pub cycle_tooltip: bool,
}

impl Default for OutlineTooltipConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            bg_color: "rgba(15, 23, 42, 0.91)".to_owned(),
            padding_x: 10.0,
            padding_y: 5.0,
            border_radius: 5.0,
            data_format: "number".to_owned(),
            thousand_separator: false,
            decimal_places: 1,
            name_color: "#ffffff".to_owned(),
            name_font_size: 11.5,
            value_color: "#38bdf8".to_owned(),
            show_title: false,
            title_text: String::new(),
            cycle_tooltip: false,
        }
    }
}

/// Outline map showcase carousel animation (`展示设置 -> 播放动画`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlineDisplayAnimConfig {
    /// Master enable switch.
    pub enabled: bool,
    /// Delay before starting carousel in seconds.
    pub delay_sec: f64,
    /// Highlight duration per region in seconds.
    pub duration_sec: f64,
    /// Whether carousel loops continuously.
    #[serde(rename = "loop")]
    pub loop_play: bool,
    /// Pause interval between loops in seconds.
    pub loop_interval_sec: f64,
}

impl Default for OutlineDisplayAnimConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            delay_sec: 0.0,
            duration_sec: 2.0,
            loop_play: true,
            loop_interval_sec: 3.0,
        }
    }
}

/// Endpoint style for GIS flyline start/end anchors (`起点&终点样式`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EndpointStyleConfig {
    /// Whether endpoint dot renders.
    pub visible: bool,
    /// `"color"` or `"image"`.
    pub mode: String,
    /// CSS color when `mode == "color"`.
    pub color: String,
    /// Optional image URL when `mode == "image"`.
    pub image_url: String,
    /// Endpoint diameter / size in px.
    pub size: f32,
}

impl Default for EndpointStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            mode: "color".to_owned(),
            color: String::new(),
            image_url: String::new(),
            size: 7.0,
        }
    }
}

/// Layer-level GIS flyline group style (`基础飞线组` right inspector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FlylineLayerStyleConfig {
    /// Group master visibility (`是否显示`).
    pub visible: bool,
    /// Whether flylines are clickable (`是否可点击`).
    pub clickable: bool,
    /// `"solid"` or `"dashed"`.
    pub line_type: String,
    /// `"curve"` or `"straight"`.
    pub line_style: String,
    /// Default stroke/comet color.
    pub color: String,
    /// Hover stroke/comet color.
    pub hover_color: String,
    /// Selected stroke/comet color.
    pub selected_color: String,
    /// Stroke width override (0 = inherit per-flyline width).
    pub width: f32,
    /// Whether flyline animation runs.
    pub animate: bool,
    /// Whether the comet head / flyer object displays (`显示飞行物`).
    pub show_fly_object: bool,
    /// Start endpoint style.
    pub start: EndpointStyleConfig,
    /// End endpoint style.
    pub end: EndpointStyleConfig,
}

impl Default for FlylineLayerStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            clickable: true,
            line_type: "solid".to_owned(),
            line_style: "curve".to_owned(),
            color: String::new(),
            hover_color: "#fde047".to_owned(),
            selected_color: "#f97316".to_owned(),
            width: 0.0,
            animate: true,
            show_fly_object: true,
            start: EndpointStyleConfig::default(),
            end: EndpointStyleConfig::default(),
        }
    }
}

/// Layer-level GIS shape group style (`圆形组` / `多边形组` right inspector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShapeLayerStyleConfig {
    /// Group master visibility (`是否显示`).
    pub visible: bool,
    /// Whether shapes are clickable (`是否可点击`).
    pub clickable: bool,
    /// Default fill CSS color.
    pub fill_color: String,
    /// Hover fill CSS color.
    pub hover_fill_color: String,
    /// Selected fill CSS color.
    pub selected_fill_color: String,
    /// Border stroke style (`"solid"` or `"dashed"`).
    #[serde(alias = "borderType")]
    pub line_type: String,
    /// Border stroke CSS color.
    pub stroke_color: String,
    /// Border stroke width (`0` = inherit per-shape width).
    pub stroke_width: f32,
}

impl Default for ShapeLayerStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            clickable: true,
            fill_color: String::new(),
            hover_fill_color: "#38bdf866".to_owned(),
            selected_fill_color: "#f59e0b66".to_owned(),
            line_type: String::new(),
            stroke_color: String::new(),
            stroke_width: 0.0,
        }
    }
}

/// Vector overlay label style (`自定义GeoJSON` / `WFS` -> `图形文本`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VectorLabelStyleConfig {
    /// Whether feature text labels display.
    pub visible: bool,
    /// Label text CSS color.
    pub color: String,
    /// Label font size px.
    pub font_size: f32,
}

impl Default for VectorLabelStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            color: String::new(),
            font_size: 10.5,
        }
    }
}

/// Layer-level GIS vector overlay style (`自定义GeoJSON` / `WFS` right inspector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VectorLayerStyleConfig {
    /// Group master visibility (`是否显示`).
    pub visible: bool,
    /// Layer stacking order (`图层层级`).
    pub z_index: i32,
    /// Minimum zoom level at which the vector layer renders (`显示层级 min`).
    pub min_zoom: f64,
    /// Maximum zoom level at which the vector layer renders (`显示层级 max`).
    pub max_zoom: f64,
    /// Default fill CSS color.
    pub fill_color: String,
    /// Hover fill CSS color.
    pub hover_fill_color: String,
    /// Selected fill CSS color.
    pub selected_fill_color: String,
    /// Border stroke type (`"solid"` or `"dashed"`).
    pub line_type: String,
    /// Border stroke CSS color.
    pub stroke_color: String,
    /// Border stroke width px (`0` = default `1.6`).
    pub stroke_width: f32,
    /// Label style settings.
    pub label: VectorLabelStyleConfig,
}

impl Default for VectorLayerStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            z_index: 0,
            min_zoom: 0.0,
            max_zoom: 22.0,
            fill_color: String::new(),
            hover_fill_color: "#38bdf866".to_owned(),
            selected_fill_color: "#f59e0b66".to_owned(),
            line_type: "solid".to_owned(),
            stroke_color: String::new(),
            stroke_width: 0.0,
            label: VectorLabelStyleConfig::default(),
        }
    }
}

/// Layer-level GIS polyline group style (`基础线段组` right inspector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PolylineLayerStyleConfig {
    /// Group master visibility (`是否显示`).
    pub visible: bool,
    /// Whether polylines are clickable.
    pub clickable: bool,
    /// `"solid"` or `"dashed"`.
    pub line_type: String,
    /// Dash length in px.
    pub dash_length: f32,
    /// Dash gap in px.
    pub dash_gap: f32,
    /// Default stroke color (empty = inherit per-polyline color).
    pub color: String,
    /// Hover stroke color.
    pub hover_color: String,
    /// Selected stroke color.
    pub selected_color: String,
    /// Stroke width override (`0` = inherit per-polyline width).
    pub width: f32,
    /// Whether animated line-dash flow runs (`线段条动画`).
    pub line_anim_enabled: bool,
    /// Line animation speed multiplier.
    pub line_anim_speed: f32,
    /// Whether stripe/arrow pattern animation runs (`图案动画`).
    pub pattern_anim_enabled: bool,
    /// Pattern animation speed multiplier.
    pub pattern_anim_speed: f32,
}

impl Default for PolylineLayerStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            clickable: true,
            line_type: String::new(),
            dash_length: 0.0,
            dash_gap: 0.0,
            color: String::new(),
            hover_color: "#fde047".to_owned(),
            selected_color: "#f97316".to_owned(),
            width: 0.0,
            line_anim_enabled: false,
            line_anim_speed: 1.0,
            pattern_anim_enabled: true,
            pattern_anim_speed: 1.0,
        }
    }
}

/// Marker group label style (`标记样式 -> 图形文本`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MarkerLabelStyleConfig {
    /// Whether marker labels display.
    pub show: bool,
    /// Label text color.
    pub color: String,
    /// Label font size px.
    pub font_size: f32,
    /// Horizontal offset px.
    pub offset_x: f32,
    /// Vertical offset px.
    pub offset_y: f32,
}

impl Default for MarkerLabelStyleConfig {
    fn default() -> Self {
        Self {
            show: true,
            color: String::new(),
            font_size: 10.5,
            offset_x: 0.0,
            offset_y: 0.0,
        }
    }
}

/// Layer-level GIS marker group style (`基础标记组` right inspector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MarkerLayerStyleConfig {
    /// Group master visibility (`是否显示`).
    pub visible: bool,
    /// Layer stacking order (`图层层级`).
    pub z_index: i32,
    /// Min visible zoom (`显示层级 min`).
    pub min_zoom: f64,
    /// Max visible zoom (`显示层级 max`).
    pub max_zoom: f64,
    /// Whether markers are clickable (`是否可点击`).
    pub clickable: bool,
    /// Optional fallback icon URL for markers without explicit `icon_url`.
    pub icon_url: String,
    /// Optional custom icon width px (`0` = automatic).
    pub width: f32,
    /// Optional custom icon height px (`0` = automatic).
    pub height: f32,
    /// Group marker opacity (`0..=1`).
    pub opacity: f32,
    /// Group default marker color override.
    pub color: String,
    /// Group hover marker color override.
    pub hover_color: String,
    /// Group selected marker color override.
    pub selected_color: String,
    /// Cluster count text color.
    pub cluster_text_color: String,
    /// Cluster count font size.
    pub cluster_font_size: f32,
    /// Optional marker label style overrides.
    pub label: MarkerLabelStyleConfig,
}

impl Default for MarkerLayerStyleConfig {
    fn default() -> Self {
        Self {
            visible: true,
            z_index: 100,
            min_zoom: 0.0,
            max_zoom: 19.0,
            clickable: true,
            icon_url: String::new(),
            width: 0.0,
            height: 0.0,
            opacity: 1.0,
            color: String::new(),
            hover_color: String::new(),
            selected_color: String::new(),
            cluster_text_color: "#ffffff".to_owned(),
            cluster_font_size: 11.0,
            label: MarkerLabelStyleConfig::default(),
        }
    }
}

/// Layer-level GIS administrative layer style (`中国各省市轮廓` right inspector).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminLayerStyleConfig {
    /// Enable 3D extruded bevel/shadow (`开启3D模式`).
    pub enable_3d_shadow: bool,
    /// Custom back button width px (`0` = automatic).
    pub back_btn_width: f32,
    /// Custom back button height px (`0` = automatic).
    pub back_btn_height: f32,
    /// Custom back button left inset px.
    pub back_btn_x: f32,
    /// Custom back button top inset px.
    pub back_btn_y: f32,
    /// Custom back button background CSS color.
    pub back_btn_bg_color: String,
}

impl Default for AdminLayerStyleConfig {
    fn default() -> Self {
        Self {
            enable_3d_shadow: false,
            back_btn_width: 0.0,
            back_btn_height: 0.0,
            back_btn_x: 14.0,
            back_btn_y: 14.0,
            back_btn_bg_color: String::new(),
        }
    }
}

/// Outline map viewport padding (`内边距`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlinePaddingConfig {
    /// `"auto"` or `"custom"`.
    pub top_mode: String,
    /// Top padding px when custom.
    pub top_px: f32,
    /// `"auto"` or `"custom"`.
    pub right_mode: String,
    /// Right padding px when custom.
    pub right_px: f32,
    /// `"auto"` or `"custom"`.
    pub bottom_mode: String,
    /// Bottom padding px when custom.
    pub bottom_px: f32,
    /// `"auto"` or `"custom"`.
    pub left_mode: String,
    /// Left padding px when custom.
    pub left_px: f32,
}

/// Synoptic meteorological scalar heatmap layer (`GIS -> 气象 -> 气象热力图`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WeatherHeatmapConfig {
    /// Master enable switch.
    pub enabled: bool,
    /// Layer stacking order.
    pub z_index: i32,
    /// Min visible zoom.
    pub min_zoom: f64,
    /// Max visible zoom.
    pub max_zoom: f64,
    /// Influence radius px.
    pub radius_px: f32,
    /// Blur factor.
    pub blur: f32,
    /// Global opacity (`0..=1`).
    pub opacity: f32,
    /// Multi-stop CSS color gradient.
    pub gradient: Vec<String>,
}

impl Default for WeatherHeatmapConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            z_index: 90,
            min_zoom: 0.0,
            max_zoom: 19.0,
            radius_px: 34.0,
            blur: 0.85,
            opacity: 0.72,
            gradient: Vec::new(),
        }
    }
}

/// Animated meteorological ocean wave layer (`GIS -> 气象 -> 波浪`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WeatherWaveConfig {
    /// Master enable switch.
    pub enabled: bool,
    /// Layer stacking order.
    pub z_index: i32,
    /// Min visible zoom.
    pub min_zoom: f64,
    /// Max visible zoom.
    pub max_zoom: f64,
    /// Wave crest count across viewport.
    pub density: usize,
    /// Drift speed multiplier.
    pub speed: f32,
    /// Crest stroke width px.
    pub line_width: f32,
    /// Global opacity (`0..=1`).
    pub opacity: f32,
    /// Wave crest CSS color.
    pub color: String,
}

impl Default for WeatherWaveConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            z_index: 92,
            min_zoom: 0.0,
            max_zoom: 19.0,
            density: 84,
            speed: 1.0,
            line_width: 1.5,
            opacity: 0.75,
            color: "#38bdf8".to_owned(),
        }
    }
}

/// Marching-Squares meteorological isoline contour layer (`GIS -> 气象 -> 等值线`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WeatherIsolineConfig {
    /// Master enable switch.
    pub enabled: bool,
    /// Layer stacking order.
    pub z_index: i32,
    /// Min visible zoom.
    pub min_zoom: f64,
    /// Max visible zoom.
    pub max_zoom: f64,
    /// Number of contour levels (`3..=18`).
    pub levels: usize,
    /// Contour interval value (hPa).
    pub interval: f32,
    /// Contour stroke width px.
    pub line_width: f32,
    /// Contour line CSS color.
    pub color: String,
    /// Whether numeric contour labels display.
    pub show_labels: bool,
    /// Numeric label font size px.
    pub label_font_size: f32,
    /// Whether translucent contour bands fill between levels.
    pub fill_bands: bool,
    /// Global opacity (`0..=1`).
    pub opacity: f32,
}

impl Default for WeatherIsolineConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            z_index: 94,
            min_zoom: 0.0,
            max_zoom: 19.0,
            levels: 8,
            interval: 4.0,
            line_width: 1.3,
            color: "#7dd3fc".to_owned(),
            show_labels: true,
            label_font_size: 10.0,
            fill_bands: false,
            opacity: 0.85,
        }
    }
}

/// Outline map 7-layer visibility and styling settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlineMapConfig {
    /// Show base administrative polygon fill/border layer (`底图`).
    pub show_base: bool,
    /// Show breathing pulse points (`呼吸点`).
    pub show_breathing: bool,
    /// Show heatmap overlay (`热力`).
    pub show_heatmap: bool,
    /// Show 3D-styled vertical bar columns (`柱状`).
    pub show_bars: bool,
    /// Show routes (`路线`).
    pub show_routes: bool,
    /// Show flylines (`飞线`).
    pub show_flylines: bool,
    /// Show markers (`标记`).
    pub show_markers: bool,
    /// Base color mode (`"adaptive"` | `"custom"`).
    pub color_mode: String,
    /// Multi-stop ShanHaiBi `数据颜色` palette.
    pub data_colors: Vec<String>,
    /// Data color max range mode (`"none"` | `"custom"`).
    pub max_range_mode: String,
    /// Custom max value for data color normalization (`最大范围`).
    pub max_range_value: f64,
    /// Base polygon fill type (`"color"` | `"image"`).
    pub fill_type: String,
    /// Optional local texture image URL when `fill_type == "image"`.
    pub fill_image_url: String,
    /// Image fill mapping (`"stretch"` | `"tile"`).
    pub fill_image_mode: String,
    /// Default polygon fill color (ShanHaiBi default `#2688eb`).
    pub base_fill_color: String,
    /// Hover polygon fill color.
    pub hover_fill_color: String,
    /// Selected polygon fill color.
    pub selected_fill_color: String,
    /// Border stroke color.
    pub border_color: String,
    /// Border stroke width in logical pixels (ShanHaiBi default `1.0`).
    pub border_width: f32,
    /// Border stroke line style (`"solid"` | `"dashed"` | `"dotted"`).
    pub border_style: String,
    /// Optional explicit outer silhouette border color (empty falls back to `outer_glow_color`).
    pub outer_border_color: String,
    /// Outer silhouette border width in logical pixels (ShanHaiBi default `1.2`).
    pub outer_border_width: f32,
    /// Outer glow strength multiplier (`0.0` disables glow, default `1.0`).
    pub outer_glow_strength: f32,
    /// Outer glow color.
    pub outer_glow_color: String,
    /// Whether polygon drop shadow is drawn.
    pub show_shadow: bool,
    /// Drop shadow color.
    pub shadow_color: String,
    /// Drop shadow offset / blur strength in pixels.
    pub shadow_blur: f32,
    /// Whether region labels are drawn.
    pub show_labels: bool,
    /// Force displaying every region label without AABB overlap culling (`强制显示所有区域名称`).
    pub force_show_labels: bool,
    /// Label color.
    pub label_color: String,
    /// Label font size.
    pub label_size: f32,
    /// Whether the South China Sea inset minimap displays.
    pub show_minimap: bool,
    /// Whether hover tooltip card displays.
    pub show_tooltip: bool,
    /// Whether return button displays when drilled down.
    pub show_back_button: bool,
    /// Maximum administrative drill-down depth (`1` = province, `2` = city, `3` = county/district; default `2`).
    pub max_drill_depth: u8,
    /// Return button icon/font height in logical pixels (ShanHaiBi default `24`).
    pub back_button_size: f32,
    /// Return button accent/text color (ShanHaiBi default `#ffffff`).
    pub back_button_color: String,
    /// Return button corner anchor (`"top-left"` | `"top-right"` | `"bottom-left"` | `"bottom-right"`).
    pub back_button_position: String,
    /// Optional transparent background (true by default for ShanHaiBi outline & relief maps).
    pub transparent_bg: bool,
    /// Outline map render engine mode (`"canvas"` | `"svg"` | `"webgpu"`).
    pub render_mode: String,
    /// Heatmap influence radius override.
    pub heat_radius: f32,
    /// Heatmap blur override.
    pub heat_blur: f32,
    /// Heatmap opacity override.
    pub heat_opacity: f32,
    /// Heatmap minimum opacity (`最小透明度`).
    pub heat_min_opacity: f32,
    /// Multi-stop heatmap gradient colors (`热力圈颜色`).
    pub heat_colors: Vec<String>,
    /// Max vertical bar height in pixels.
    pub bar_max_height: f32,
    /// Bar column width in pixels.
    pub bar_width: f32,
    /// Bar fill color.
    pub bar_color: String,
    /// Breathing point color.
    pub breathing_color: String,
    /// Breathing point base radius.
    pub breathing_radius: f32,
    /// Breathing point minimum value-scaled radius.
    pub breathing_min_radius: f32,
    /// Breathing point maximum value-scaled radius.
    pub breathing_max_radius: f32,
    /// Breathing point shape (`circle`, `rect`, `roundRect`, `diamond`, `triangle`, `pin`, `arrow`).
    pub breathing_shape: String,
    /// Whether breathing point names render (`显示名称`).
    pub breathing_show_name: bool,
    /// Default route stroke color.
    pub route_color: String,
    /// Default route stroke width.
    pub route_width: f32,
    /// Whether routes render dashed (`路线虚线`).
    pub route_dashed: bool,
    /// Default route pattern (`"solid"` | `"dashed"` | `"stripe"` | `"arrow"`).
    pub route_pattern: String,
    /// Default flyline color.
    pub flyline_color: String,
    /// Default flyline stroke width.
    pub flyline_width: f32,
    /// Default flyline arc curvature.
    pub flyline_curvature: f32,
    /// Default flyline speed multiplier.
    pub flyline_speed: f32,
    /// Flyline animation mode (`"flyline"` | `"route"`).
    pub flyline_anim_type: String,
    /// Whether flyline glow trail highlight renders.
    pub flyline_highlight: bool,
    /// Flyer icon style (`"arrow"` | `"circle"` | `"plane"`).
    pub flyline_symbol_style: String,
    /// Default marker color.
    pub marker_color: String,
    /// Default marker size multiplier.
    pub marker_size: f32,
    /// Default marker shape (`"pin"` | `"circle"` | `"hex"` | `"diamond"` | `"pulse"`).
    pub marker_shape: String,
    /// Optional marker image URL override (`标记层 -> 标记图片`).
    pub marker_image_url: String,
    /// Optional marker icon width px.
    pub marker_width: f32,
    /// Optional marker icon height px.
    pub marker_height: f32,
    /// Marker opacity (`0..=1`).
    pub marker_opacity: f32,
    /// Whether marker labels render (`标记层 -> 显示名称`).
    pub marker_show_name: bool,
    /// Marker label screen offset `[dx, dy]`.
    pub marker_name_offset: [f32; 2],
    /// Whether coordinate graticule axes display (`轴`).
    pub show_axis: bool,
    /// X axis title (`经度 (°E)`).
    pub axis_x_label: String,
    /// Y axis title (`纬度 (°N)`).
    pub axis_y_label: String,
    /// Optional legend configuration (`图例`).
    pub legend: OutlineLegendConfig,
    /// Optional tooltip styling (`提示信息`).
    pub tooltip: OutlineTooltipConfig,
    /// Optional showcase auto-carousel animation (`展示设置 -> 播放动画`).
    pub display_anim: OutlineDisplayAnimConfig,
    /// Optional viewport padding (`内边距`).
    pub padding: OutlinePaddingConfig,
    /// Multi-range choropleth buckets.
    pub ranges: Vec<ChoroplethRange>,
    /// Region metric values.
    pub data: Vec<OutlineRegionDatum>,
    /// Dedicated breathing-point layer data (isolated from base `data` when both are bound).
    pub breathing_data: Vec<OutlineRegionDatum>,
    /// Dedicated bar-column layer data (isolated from base `data` when both are bound).
    pub bar_data: Vec<OutlineRegionDatum>,
}

impl Default for OutlineMapConfig {
    fn default() -> Self {
        Self {
            show_base: true,
            show_breathing: false,
            show_heatmap: false,
            show_bars: false,
            show_routes: false,
            show_flylines: false,
            show_markers: false,
            color_mode: "adaptive".to_owned(),
            data_colors: Vec::new(),
            max_range_mode: "none".to_owned(),
            max_range_value: 100.0,
            fill_type: "color".to_owned(),
            fill_image_url: String::new(),
            fill_image_mode: "stretch".to_owned(),
            base_fill_color: "#2688eb".to_owned(),
            hover_fill_color: "#38bdf8".to_owned(),
            selected_fill_color: "#f59e0b".to_owned(),
            border_color: "#ffffff66".to_owned(),
            border_width: 1.0,
            border_style: "solid".to_owned(),
            outer_border_color: String::new(),
            outer_border_width: 1.2,
            outer_glow_strength: 1.0,
            outer_glow_color: "#00abff".to_owned(),
            show_shadow: false,
            shadow_color: "#020617aa".to_owned(),
            shadow_blur: 6.0,
            show_labels: true,
            force_show_labels: false,
            label_color: "#e2f1ff".to_owned(),
            label_size: 10.5,
            show_minimap: true,
            show_tooltip: true,
            show_back_button: true,
            max_drill_depth: 2,
            back_button_size: 24.0,
            back_button_color: "#ffffff".to_owned(),
            back_button_position: "top-left".to_owned(),
            transparent_bg: true,
            render_mode: "canvas".to_owned(),
            heat_radius: 32.0,
            heat_blur: 0.85,
            heat_opacity: 0.82,
            heat_min_opacity: 0.0,
            heat_colors: Vec::new(),
            bar_max_height: 56.0,
            bar_width: 8.0,
            bar_color: "#38bdf8".to_owned(),
            breathing_color: "#22d3ee".to_owned(),
            breathing_radius: 4.5,
            breathing_min_radius: 0.0,
            breathing_max_radius: 0.0,
            breathing_shape: "circle".to_owned(),
            breathing_show_name: false,
            route_color: "#22d3ee".to_owned(),
            route_width: 2.2,
            route_dashed: false,
            route_pattern: "arrow".to_owned(),
            flyline_color: "#38bdf8".to_owned(),
            flyline_width: 1.8,
            flyline_curvature: 0.24,
            flyline_speed: 1.0,
            flyline_anim_type: "flyline".to_owned(),
            flyline_highlight: false,
            flyline_symbol_style: "circle".to_owned(),
            marker_color: "#38bdf8".to_owned(),
            marker_size: 1.0,
            marker_shape: "pin".to_owned(),
            marker_image_url: String::new(),
            marker_width: 0.0,
            marker_height: 0.0,
            marker_opacity: 1.0,
            marker_show_name: true,
            marker_name_offset: [0.0, 0.0],
            show_axis: false,
            axis_x_label: "经度 (°E)".to_owned(),
            axis_y_label: "纬度 (°N)".to_owned(),
            legend: OutlineLegendConfig::default(),
            tooltip: OutlineTooltipConfig::default(),
            display_anim: OutlineDisplayAnimConfig::default(),
            padding: OutlinePaddingConfig::default(),
            ranges: Vec::new(),
            data: Vec::new(),
            breathing_data: Vec::new(),
            bar_data: Vec::new(),
        }
    }
}

/// Per-region display, label & graphic style overrides configured via ShanHaiBi `地区 | v4.7.14` inspector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RegionNodeOverride {
    /// Administrative 6-digit adcode (e.g. `"110000"`).
    pub adcode: String,
    /// Whether this region renders (`是否显示`).
    pub visible: bool,
    /// Optional custom display label (`图形文本`).
    pub label: Option<String>,
    /// Label screen pixel offset `[dx, dy]` (`文字偏移`).
    pub label_offset: [f32; 2],
    /// Optional layer stacking priority (`图层层级`).
    pub z_index: i32,
    /// Optional per-region fill color override (`图形样式 -> 填充颜色`).
    pub fill_color: Option<String>,
    /// Optional per-region border color override (`图形样式 -> 边框颜色`).
    pub border_color: Option<String>,
    /// Optional per-region label text color override (`图形样式 -> 文字颜色`).
    pub text_color: Option<String>,
}

impl Default for RegionNodeOverride {
    fn default() -> Self {
        Self {
            adcode: String::new(),
            visible: true,
            label: None,
            label_offset: [0.0, 0.0],
            z_index: 300,
            fill_color: None,
            border_color: None,
            text_color: None,
        }
    }
}

/// Placed industry element icon item from the `元素` resource rail tab (`默认元素 | v4.7.14`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MapElementItem {
    /// Stable identifier.
    pub id: String,
    /// Display label.
    pub name: String,
    /// Local icon URL under `/kits/map2d/icons/element/...`.
    pub icon_url: String,
    /// Longitude in degrees.
    pub lon: f64,
    /// Latitude in degrees.
    pub lat: f64,
    /// Display size in logical pixels (fallback when `width`/`height` are omitted).
    pub size: f32,
    /// Optional tint color.
    pub color: Option<String>,
    /// Whether the element renders (`是否显示`, default `true`).
    pub visible: bool,
    /// Element stacking order (`图层层级`, ShanHaiBi default `120`).
    pub z_index: i32,
    /// Minimum zoom level (`显示层级 min`, default `0`).
    pub min_zoom: f64,
    /// Maximum zoom level (`显示层级 max`, default `19`).
    pub max_zoom: f64,
    /// Whether clicking selects/triggers the element (`是否可点击`, default `true`).
    pub clickable: bool,
    /// Optional explicit width in logical pixels (`元素尺寸 W`).
    pub width: Option<f32>,
    /// Optional explicit height in logical pixels (`元素尺寸 H`).
    pub height: Option<f32>,
    /// Static clockwise rotation angle in degrees (`旋转`, `0..=360`).
    pub rotation_deg: f32,
    /// Continuous auto-rotation animation switch (`自动旋转`).
    pub auto_rotate: bool,
    /// Whether the caption text beneath the icon renders (`文本 -> 是否显示`).
    pub show_label: bool,
    /// Optional bound popup layer ID (`面板设置`).
    pub popup_layer_id: Option<String>,
    /// Whether `元素尺寸` width/height keep aspect ratio locked.
    pub lock_aspect: bool,
    /// Whether `水球 -> 启用水球` liquid-level overlay renders.
    pub water_ball_enabled: bool,
    /// Optional water-ball fill fraction (`0.0..=1.0`, default `0.62`).
    pub water_ball_value: f32,
    /// Post-process background blend mode (`后处理 -> 背景处理`: `"normal"`, `"multiply"`, `"screen"`, `"overlay"`).
    pub blend_mode: String,
    /// Whether `后处理 -> 使用滤镜` is enabled.
    pub filter_enabled: bool,
    /// Whether `后处理 -> 着色` tint overlay is enabled.
    pub tint_enabled: bool,
    /// Post-process grayscale (`0..=100`).
    pub grayscale: f32,
    /// Post-process invert (`0..=100`).
    pub invert: f32,
    /// Post-process sepia (`0..=100`).
    pub sepia: f32,
    /// Post-process hue rotation in degrees (`-180..=180`).
    pub hue_rotate: f32,
    /// Post-process saturation percentage (`0..=300`, `100` = neutral).
    pub saturate: f32,
    /// Post-process brightness percentage (`0..=300`, `100` = neutral).
    pub brightness: f32,
    /// Post-process contrast percentage (`0..=300`, `100` = neutral).
    pub contrast: f32,
    /// Post-process blur radius in px (`0..=30`).
    pub blur_px: f32,
}

impl Default for MapElementItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            icon_url: String::new(),
            lon: 0.0,
            lat: 0.0,
            size: 28.0,
            color: None,
            visible: true,
            z_index: 120,
            min_zoom: 0.0,
            max_zoom: 19.0,
            clickable: true,
            width: None,
            height: None,
            rotation_deg: 0.0,
            auto_rotate: false,
            show_label: true,
            popup_layer_id: None,
            lock_aspect: true,
            water_ball_enabled: false,
            water_ball_value: 0.62,
            blend_mode: "normal".to_owned(),
            filter_enabled: false,
            tint_enabled: false,
            grayscale: 0.0,
            invert: 0.0,
            sepia: 0.0,
            hue_rotate: 0.0,
            saturate: 100.0,
            brightness: 100.0,
            contrast: 100.0,
            blur_px: 0.0,
        }
    }
}

/// Complete v2 WhaleMap2D configuration (forward & backward compatible with v1 envelopes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WhaleMap2dConfig {
    /// Envelope schema version (`1` legacy, `2` full v2).
    pub version: u32,
    /// Active 7-theme preset.
    pub theme: MapTheme,
    /// Imagery service protocol.
    pub imagery_protocol: ImageryProtocol,
    /// Show raster imagery tile layer.
    pub show_imagery: bool,
    /// Imagery tile layer z-order (`影像设置 -> 图层层级`, ShanHaiBi default `0`).
    pub imagery_z_index: i32,
    /// Imagery tile minimum zoom level (`影像设置 -> 显示层级 min`, default `0`).
    pub imagery_min_zoom: f64,
    /// Imagery tile maximum zoom level (`影像设置 -> 显示层级 max`, default `19`).
    pub imagery_max_zoom: f64,
    /// TianDiTu WMTS layer identifier.
    pub tianditu_layer: String,
    /// TianDiTu API key (`tk`).
    pub tianditu_key: String,
    /// WMTS style parameter.
    pub wmts_style: String,
    /// WMTS tile matrix set parameter.
    pub wmts_tile_matrix_set: String,
    /// Mapbox access token.
    pub mapbox_access_token: String,
    /// Mapbox style URL.
    pub mapbox_style_url: String,
    /// Custom XYZ/TMS/WMS/ArcGIS/SuperMap service URL.
    pub custom_service_url: String,
    /// Optional WFS vector endpoint URL.
    pub wfs_url: String,
    /// Base geographic scope.
    pub region_scope: RegionScope,
    /// Active projection mode.
    pub projection: ProjectionMode,
    /// Custom GeoJSON endpoint URL.
    pub geo_json_url: String,
    /// Inline custom GeoJSON document (for `自定义地图` or uploaded `.geojson` files).
    pub custom_geo_json: Option<String>,
    /// Whether basemap detail/vector backdrop renders (`显示底图`).
    pub basemap_visible: bool,
    /// Feature property key used for matching/labels.
    pub geo_json_key_prop: String,
    /// Whether regions are clickable.
    pub geo_json_clickable: bool,
    /// Auto-refresh interval in seconds (`0` disables).
    pub geo_json_refresh_sec: u32,
    /// Tile masking mode during administrative drill-down.
    pub mask_mode: TileMaskMode,
    /// Whether clicking/double-clicking drills down into child regions.
    pub drill_enabled: bool,
    /// Whether right-clicking the map returns up one drill-down level (`右键返回`).
    pub right_click_back: bool,
    /// Drill trigger mode (`"double"` or `"single"`, `下钻触发方式`).
    pub drill_trigger: String,
    /// Drill transition animation duration in milliseconds (`切换时长`, ShanHaiBi default 500ms).
    pub drill_duration_ms: f64,
    /// Viewport padding `[top, right, bottom, left]` in pixels used when fitting drilled regions (`视窗内边距`).
    pub drill_padding: [f32; 4],
    /// Administrative boundary layer z-order (`图层层级`, ShanHaiBi default 300).
    pub admin_z_index: i32,
    /// Minimum zoom level at which administrative boundary overlays render (`显示层级 min`, default 0).
    pub admin_min_zoom: f64,
    /// Maximum zoom level at which administrative boundary overlays render (`显示层级 max`, default 19).
    pub admin_max_zoom: f64,
    /// Optional popup panel layer ID bound to administrative region clicks (`面板设置`).
    pub admin_popup_layer_id: Option<String>,
    /// Whether the top-left `返回上一级` button renders when drilled down (`返回按钮`).
    pub show_back_button: bool,
    /// Locks camera pan and zoom interaction (`锁定视角`).
    pub lock_camera: bool,
    /// Region adcodes explicitly blocked from drilling down via per-region `开启下钻` toggle.
    pub drill_disabled_adcodes: Vec<String>,
    /// Per-region visibility and label overrides (`地区 | v4.7.14`).
    pub region_overrides: Vec<RegionNodeOverride>,
    /// Currently active administrative adcode (`"100000"` = China).
    pub active_adcode: String,
    /// Customizable label on the top-left return button.
    pub back_button_text: String,
    /// Enable 3D extruded outer border sidewall effect.
    pub enable_3d_contour: bool,
    /// Sidewall height in logical pixels when `enable_3d_contour` is true.
    pub contour_height_px: f32,
    /// Sidewall color.
    pub contour_side_color: String,
    /// 8-field raster filter.
    pub filter: MapFilter,
    /// Map tile opacity (`0..=1`).
    pub tile_opacity: f32,
    /// Map rendering resolution scale (`0.5..=2.0`, wired to `地图渲染分辨率`).
    pub render_resolution: f32,
    /// Whether South China Sea inset minimap displays on China maps.
    pub show_south_china_sea: bool,
    /// Whether scale bar displays.
    pub show_scale_bar: bool,
    /// Whether animated wind streamlines render.
    pub wind_field_enabled: bool,
    /// Wind speed multiplier.
    pub wind_field_speed: f32,
    /// Wind streamline color.
    pub wind_field_color: String,
    /// Wind particle trail count (`16..=420`).
    pub wind_field_particle_count: usize,
    /// Wind trail line width in logical pixels.
    pub wind_field_line_width: f32,
    /// Wind trail opacity (`0.0..=1.0`).
    pub wind_field_opacity: f32,
    /// Optional custom U/V vector grid JSON.
    pub wind_field_uv_json: Option<String>,
    /// Data-bound meteorological samples hydrated from `weatherDataField`.
    pub weather_samples: Vec<WeatherSample>,
    /// Synoptic meteorological heatmap overlay (`GIS -> 气象 -> 气象热力图`).
    pub weather_heatmap: WeatherHeatmapConfig,
    /// Animated ocean swell wave overlay (`GIS -> 气象 -> 波浪`).
    pub weather_wave: WeatherWaveConfig,
    /// Marching-Squares isoline contour overlay (`GIS -> 气象 -> 等值线`).
    pub weather_isoline: WeatherIsolineConfig,
    /// Master visibility toggle for plotting heatmap layer (`热力图 -> 是否显示`).
    pub heatmap_visible: bool,
    /// Receive cross-component search/selection linkage.
    pub receive_selection: bool,
    /// Search match property field name.
    pub search_field: String,
    /// Focused marker ID from search linkage.
    pub focused_marker_id: Option<String>,
    /// Focused marker display name.
    pub focused_marker_name: Option<String>,
    /// Focused map center `[lon, lat]`.
    pub focused_center: Option<[f64; 2]>,
    /// Current default map zoom level.
    pub zoom: f64,
    /// Default center `[lon, lat]`.
    pub center: [f64; 2],
    /// Minimum zoom level.
    pub min_zoom: f64,
    /// Maximum zoom level.
    pub max_zoom: f64,
    /// Enable spatial marker clustering.
    pub cluster_enabled: bool,
    /// Clustering pixel radius.
    pub cluster_distance_px: f32,
    /// Hide markers outside active drilled-down region.
    pub hide_markers_outside_region: bool,
    /// Multi-tier clustering thresholds.
    pub cluster_tiers: Vec<ClusterTier>,
    /// Plotting markers.
    pub markers: Vec<MapMarker>,
    /// Plotting flylines.
    pub flylines: Vec<MapFlyline>,
    /// Plotting polylines/routes.
    pub polylines: Vec<MapPolyline>,
    /// Plotting circles & polygons.
    pub shapes: Vec<MapShape>,
    /// Tactical military plots.
    pub military_plots: Vec<MilitaryPlotItem>,
    /// Heatmap points.
    pub heat_points: Vec<HeatPoint>,
    /// Heatmap radius in logical pixels.
    pub heatmap_radius_px: f32,
    /// Heatmap Gaussian blur factor (`0.15..=1.5`).
    pub heatmap_blur: f32,
    /// Heatmap global opacity (`0.0..=1.0`).
    pub heatmap_opacity: f32,
    /// Heatmap CSS color ramp stops from low to high density.
    pub heatmap_gradient: Vec<String>,
    /// Placed industry element icon markers.
    pub elements: Vec<MapElementItem>,
    /// Layer tree groups temporarily hidden by eye toggles.
    pub hidden_groups: Vec<String>,
    /// Path animations.
    pub path_animations: Vec<PathAnimationItem>,
    /// Measurement configuration.
    pub measure: MeasureConfig,
    /// Saved camera presets.
    pub camera_presets: Vec<CameraViewPreset2d>,
    /// Outline map 7-layer config (used by `map-china`, `map-world`, `map-usa`, `map-custom`).
    pub outline: OutlineMapConfig,
    /// GIS administrative layer style overrides (`中国各省市轮廓`).
    pub admin_layer_style: AdminLayerStyleConfig,
    /// GIS marker group style overrides (`基础标记组`).
    pub marker_layer_style: MarkerLayerStyleConfig,
    /// GIS flyline group style overrides (`基础飞线组`).
    pub flyline_layer_style: FlylineLayerStyleConfig,
    /// GIS polyline group style overrides (`基础线段组`).
    pub polyline_layer_style: PolylineLayerStyleConfig,
    /// GIS circle group style overrides (`圆形组`).
    pub circle_layer_style: ShapeLayerStyleConfig,
    /// GIS polygon group style overrides (`多边形组`).
    pub polygon_layer_style: ShapeLayerStyleConfig,
    /// GIS custom GeoJSON vector layer style overrides (`GeoJSON`).
    pub geo_json_layer_style: VectorLayerStyleConfig,
    /// GIS WFS vector layer style overrides (`WFS`).
    pub wfs_layer_style: VectorLayerStyleConfig,
}

impl Default for WhaleMap2dConfig {
    fn default() -> Self {
        Self {
            version: 2,
            theme: MapTheme::DarkBlue,
            imagery_protocol: ImageryProtocol::Default,
            show_imagery: true,
            imagery_z_index: 0,
            imagery_min_zoom: 0.0,
            imagery_max_zoom: 19.0,
            tianditu_layer: "vec_w".to_owned(),
            tianditu_key: String::new(),
            wmts_style: "default".to_owned(),
            wmts_tile_matrix_set: "w".to_owned(),
            mapbox_access_token: String::new(),
            mapbox_style_url: "mapbox://styles/mapbox/dark-v11".to_owned(),
            custom_service_url: String::new(),
            wfs_url: String::new(),
            region_scope: RegionScope::China,
            projection: ProjectionMode::WebMercator,
            geo_json_url: String::new(),
            custom_geo_json: None,
            basemap_visible: true,
            geo_json_key_prop: "name".to_owned(),
            geo_json_clickable: true,
            geo_json_refresh_sec: 0,
            mask_mode: TileMaskMode::Full,
            drill_enabled: true,
            right_click_back: true,
            drill_trigger: "double".to_owned(),
            drill_duration_ms: 500.0,
            drill_padding: [150.0, 150.0, 150.0, 150.0],
            admin_z_index: 300,
            admin_min_zoom: 0.0,
            admin_max_zoom: 19.0,
            admin_popup_layer_id: None,
            show_back_button: true,
            lock_camera: false,
            drill_disabled_adcodes: Vec::new(),
            region_overrides: Vec::new(),
            active_adcode: "100000".to_owned(),
            back_button_text: "返回上一级".to_owned(),
            enable_3d_contour: false,
            contour_height_px: 10.0,
            contour_side_color: "#0b3b66".to_owned(),
            filter: MapFilter::default(),
            tile_opacity: 1.0,
            render_resolution: 1.0,
            show_south_china_sea: true,
            show_scale_bar: true,
            wind_field_enabled: false,
            wind_field_speed: 1.0,
            wind_field_color: "#38bdf8".to_owned(),
            wind_field_particle_count: 140,
            wind_field_line_width: 1.4,
            wind_field_opacity: 0.78,
            wind_field_uv_json: None,
            weather_samples: Vec::new(),
            weather_heatmap: WeatherHeatmapConfig::default(),
            weather_wave: WeatherWaveConfig::default(),
            weather_isoline: WeatherIsolineConfig::default(),
            heatmap_visible: true,
            receive_selection: true,
            search_field: "name".to_owned(),
            focused_marker_id: None,
            focused_marker_name: None,
            focused_center: None,
            zoom: 4.0,
            center: [104.2, 35.8],
            min_zoom: 1.5,
            max_zoom: 18.0,
            cluster_enabled: false,
            cluster_distance_px: 48.0,
            hide_markers_outside_region: false,
            cluster_tiers: vec![
                ClusterTier {
                    max_count: 5,
                    color: "#22d3ee".to_owned(),
                    radius: 14.0,
                },
                ClusterTier {
                    max_count: 20,
                    color: "#f59e0b".to_owned(),
                    radius: 18.0,
                },
                ClusterTier {
                    max_count: u32::MAX,
                    color: "#ef4444".to_owned(),
                    radius: 22.0,
                },
            ],
            markers: Vec::new(),
            flylines: Vec::new(),
            polylines: Vec::new(),
            shapes: Vec::new(),
            military_plots: Vec::new(),
            heat_points: Vec::new(),
            heatmap_radius_px: 28.0,
            heatmap_blur: 0.85,
            heatmap_opacity: 0.82,
            heatmap_gradient: Vec::new(),
            elements: Vec::new(),
            hidden_groups: Vec::new(),
            path_animations: Vec::new(),
            measure: MeasureConfig::default(),
            camera_presets: Vec::new(),
            outline: OutlineMapConfig::default(),
            admin_layer_style: AdminLayerStyleConfig::default(),
            marker_layer_style: MarkerLayerStyleConfig::default(),
            flyline_layer_style: FlylineLayerStyleConfig::default(),
            polyline_layer_style: PolylineLayerStyleConfig::default(),
            circle_layer_style: ShapeLayerStyleConfig::default(),
            polygon_layer_style: ShapeLayerStyleConfig::default(),
            geo_json_layer_style: VectorLayerStyleConfig::default(),
            wfs_layer_style: VectorLayerStyleConfig::default(),
        }
    }
}

impl WhaleMap2dConfig {
    /// Builds default configuration appropriate for the given component preset ID.
    #[must_use]
    pub fn for_preset(preset_id: Option<&str>) -> Self {
        let scope = RegionScope::from_preset(preset_id);
        let theme = MapTheme::from_preset(preset_id);
        let (center, zoom, min_zoom, active_adcode) = match scope {
            RegionScope::China => ([105.95, 36.75], 4.65, 1.5, "100000"),
            RegionScope::Custom => ([105.95, 36.75], 4.65, 0.5, "custom"),
            RegionScope::Usa => ([-118.0, 48.0], 2.2, 0.5, "usa"),
            RegionScope::World => ([12.0, 18.0], 1.1, 0.5, "world"),
        };
        let is_outline = Self::is_outline_preset(preset_id);
        let mut cfg = Self {
            theme,
            region_scope: scope,
            active_adcode: active_adcode.to_owned(),
            center,
            zoom,
            min_zoom,
            drill_trigger: if is_outline {
                "single".to_owned()
            } else {
                "double".to_owned()
            },
            show_south_china_sea: matches!(scope, RegionScope::China),
            ..Self::default()
        };
        if matches!(preset_id, Some("map-world-1" | "map-world-2")) {
            cfg.projection = ProjectionMode::PlateCarree;
            cfg.center = [0.0, 0.0];
            cfg.zoom = 2.0768;
            cfg.outline.transparent_bg = true;
            cfg.outline.show_breathing = false;
            cfg.outline.border_style = "dotted".to_owned();
            cfg.outline.border_color = if preset_id == Some("map-world-2") {
                "#0f172a44".to_owned()
            } else {
                "#ffffff44".to_owned()
            };
            cfg.outline.label_color = if preset_id == Some("map-world-2") {
                "#0f172a".to_owned()
            } else {
                "#e2f1ff".to_owned()
            };
            cfg.outline.base_fill_color = "#00000000".to_owned();
            cfg.show_imagery = false;
        }
        if preset_id == Some("map-flyline") {
            cfg.flylines = vec![
                MapFlyline {
                    id: "wm-fl-1".to_owned(),
                    name: "北京-杭州干线".to_owned(),
                    from: [116.3919, 39.9071],
                    to: [120.1551, 30.2741],
                    color: Some("#38bdf8".to_owned()),
                    curvature: Some(0.24),
                    speed: Some(1.0),
                    width: Some(2.0),
                    popup_layer_id: None,
                    ..MapFlyline::default()
                },
                MapFlyline {
                    id: "wm-fl-2".to_owned(),
                    name: "杭州-深圳干线".to_owned(),
                    from: [120.1551, 30.2741],
                    to: [114.0579, 22.5431],
                    color: Some("#22d3ee".to_owned()),
                    curvature: Some(0.24),
                    speed: Some(1.0),
                    width: Some(2.0),
                    popup_layer_id: None,
                    ..MapFlyline::default()
                },
            ];
        }
        cfg.markers = default_markers_for_scope(scope, theme);
        cfg
    }

    /// Parses `__whaleMap2d` (v1 or v2) losslessly from a `WidgetConfig`, falling back to preset defaults.
    #[must_use]
    pub fn from_widget_config(preset_id: Option<&str>, wc: &WidgetConfig) -> Self {
        let mut cfg = Self::for_preset(preset_id);
        let Some(raw) = wc.content.as_deref() else {
            return cfg;
        };
        let trimmed = raw.trim();
        if !trimmed.starts_with('{') {
            return cfg;
        }
        let Ok(root) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            return cfg;
        };
        let Some(envelope) = root.get("__whaleMap2d") else {
            return cfg;
        };
        if let Ok(parsed) = serde_json::from_value::<Self>(envelope.clone()) {
            // Preserve preset-derived defaults when a partial/v1 envelope omits those keys.
            let def = Self::for_preset(preset_id);
            let had_theme = envelope.get("theme").is_some();
            let had_scope = envelope.get("regionScope").is_some();
            let had_center = envelope.get("center").is_some();
            let had_zoom = envelope.get("zoom").is_some();
            let had_active_adcode = envelope.get("activeAdcode").is_some();
            cfg = parsed;
            if !had_theme {
                cfg.theme = def.theme;
            }
            if !had_scope {
                cfg.region_scope = def.region_scope;
            }
            if !had_center || (cfg.center[0].abs() < 1e-6 && cfg.center[1].abs() < 1e-6) {
                cfg.center = def.center;
            }
            if !had_zoom {
                cfg.zoom = def.zoom;
            }
            if !had_active_adcode {
                cfg.active_adcode = def.active_adcode;
            }
            if envelope.get("showSouthChinaSea").is_none() {
                cfg.show_south_china_sea = matches!(cfg.region_scope, RegionScope::China);
            }
            if envelope.get("minZoom").is_none()
                && matches!(
                    cfg.region_scope,
                    RegionScope::World | RegionScope::Usa | RegionScope::Custom
                )
            {
                cfg.min_zoom = 0.5;
            }
            if envelope.get("drillTrigger").is_none() && Self::is_outline_preset(preset_id) {
                cfg.drill_trigger = "single".to_owned();
            }
            if matches!(preset_id, Some("map-world-1" | "map-world-2")) {
                if envelope.get("projection").is_none() {
                    cfg.projection = ProjectionMode::PlateCarree;
                }
                if envelope.get("outline").is_none() {
                    cfg.outline.transparent_bg = true;
                    cfg.outline.border_style = "dotted".to_owned();
                    cfg.outline.base_fill_color = "#00000000".to_owned();
                }
            }
            if cfg.region_scope != RegionScope::China
                && (cfg.active_adcode.is_empty() || cfg.active_adcode == "100000")
            {
                cfg.active_adcode = match cfg.region_scope {
                    RegionScope::World => "world",
                    RegionScope::Usa => "usa",
                    RegionScope::Custom => "custom",
                    RegionScope::China => "100000",
                }
                .to_owned();
            }
            if let Some(fc) = cfg.focused_center {
                cfg.center = fc;
            }
        }
        cfg
    }

    /// Returns whether `preset_id` denotes an outline choropleth map (`map-china`, `map-world*`, `map-usa`, `map-custom`).
    #[must_use]
    pub fn is_outline_preset(preset_id: Option<&str>) -> bool {
        matches!(
            preset_id,
            Some(
                "map-china"
                    | "map-world"
                    | "map-world-1"
                    | "map-world-2"
                    | "map-usa"
                    | "map-custom"
            )
        )
    }
}

fn default_markers_for_scope(scope: RegionScope, theme: MapTheme) -> Vec<MapMarker> {
    let theme_color = match theme {
        MapTheme::BlackGold => "#e8be60",
        MapTheme::Basic => "#1677ff",
        MapTheme::GrassGreen => "#34d399",
        MapTheme::DarkBlue => "#00abff",
        MapTheme::BlueBlack => "#70acff",
        MapTheme::LightBlue => "#148eeb",
        MapTheme::Satellite => "#6b9cf6",
    };
    match scope {
        RegionScope::World => vec![
            MapMarker {
                id: "wm-mk-1".to_owned(),
                name: "杭州中心".to_owned(),
                lon: 120.1551,
                lat: 30.2741,
                value: Some(96.0),
                color: Some("#38bdf8".to_owned()),
                ..MapMarker::default()
            },
            MapMarker {
                id: "wm-mk-2".to_owned(),
                name: "伦敦节点".to_owned(),
                lon: -0.1276,
                lat: 51.5072,
                value: Some(82.0),
                color: Some("#22d3ee".to_owned()),
                ..MapMarker::default()
            },
            MapMarker {
                id: "wm-mk-3".to_owned(),
                name: "纽约节点".to_owned(),
                lon: -74.006,
                lat: 40.7128,
                value: Some(88.0),
                color: Some("#f59e0b".to_owned()),
                ..MapMarker::default()
            },
        ],
        RegionScope::Usa => vec![
            MapMarker {
                id: "wm-mk-1".to_owned(),
                name: "旧金山".to_owned(),
                lon: -122.4194,
                lat: 37.7749,
                value: Some(92.0),
                color: Some("#38bdf8".to_owned()),
                ..MapMarker::default()
            },
            MapMarker {
                id: "wm-mk-2".to_owned(),
                name: "纽约".to_owned(),
                lon: -74.006,
                lat: 40.7128,
                value: Some(95.0),
                color: Some("#f59e0b".to_owned()),
                ..MapMarker::default()
            },
        ],
        RegionScope::China | RegionScope::Custom => vec![MapMarker {
            id: "wm-mk-1".to_owned(),
            name: "多算科技".to_owned(),
            lon: 119.992,
            lat: 30.2797,
            value: Some(98.0),
            color: Some(theme_color.to_owned()),
            shape: Some("pin".to_owned()),
            icon_url: Some("/kits/map2d/icons/marker-default.webp".to_owned()),
            ..MapMarker::default()
        }],
    }
}
