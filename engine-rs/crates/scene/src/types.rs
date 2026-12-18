//! Domain types for Shanhaibi-compatible 2D dashboards and 3D digital-twin scenes.

use crate::twin_v2::{TwinNodeExt, TwinSceneDocument};

/// World-space width of a 16:9 2D board in engine units.
pub const BOARD_WORLD_WIDTH: f32 = 16.0;
/// World-space height of a 16:9 2D board in engine units.
pub const BOARD_WORLD_HEIGHT: f32 = 9.0;
/// Maximum number of layers permitted per board.
pub const MAX_BOARD_LAYERS: usize = 512;

/// A legacy scene in right-handed world coordinates, in meters, with Y up.
#[derive(Debug, Clone, PartialEq)]
pub struct Scene {
    /// The view into the scene.
    pub camera: CameraPose,
    /// The initial solid geometry.
    pub cuboids: Vec<SceneCuboid>,
}

/// The position and target of a perspective camera.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CameraPose {
    /// The camera position, in XYZ order.
    pub position: [f32; 3],
    /// The point the camera looks at, in XYZ order.
    pub target: [f32; 3],
}

impl Default for CameraPose {
    fn default() -> Self {
        Self {
            position: [11.0, 8.5, 13.0],
            target: [0.0, 0.7, 0.0],
        }
    }
}

/// A solid box aligned with the world axes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SceneCuboid {
    /// The box center, in XYZ order.
    pub center: [f32; 3],
    /// The full width, height and depth along the respective axes.
    pub size: [f32; 3],
    /// The sRGB color, with each channel in the range 0 to 1.
    pub color: [f32; 3],
}

/// Rendering mode controlling editor overlays vs finished runtime output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RenderMode {
    /// Interactive editor canvas with artboard grid, selection gizmos, and snap guides.
    #[default]
    Editor,
    /// Fullscreen preview mode with interactive widgets and carousel playback.
    Preview,
    /// Published finished project viewer mode.
    Published,
}

/// Active board coordinate space.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SceneView {
    /// 2D visualization board (`16:9` artboard space).
    #[default]
    Board,
    /// 3D digital twin scene (`Y` up in meters).
    Scene,
}

/// Which board stack role is currently active in the editor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ActiveRole {
    /// Main sub-board.
    #[default]
    Board,
    /// Foreground overlay board rendered above all sub-boards.
    Fore,
    /// Background underlay board rendered below all sub-boards.
    Back,
}

/// Shanhaibi fullscreen display modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DisplayMode {
    /// Proportional fit inside viewport (letterboxed with `fill_color`).
    #[default]
    Contain,
    /// Proportional cover filling shorter edge (longer edge scrollable).
    Cover,
    /// Responsive scaling adapting to viewport size.
    Responsive,
    /// Render at native `1:1` pixel size without scaling.
    Original,
    /// Stretch non-proportionally to fill viewport bounds.
    Stretch,
}

/// Internal component layout policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LayoutMode {
    /// Fixed pixel positions.
    #[default]
    Static,
    /// Fluid adaptive spacing.
    Fluid,
}

/// Background media fill mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BackgroundFillMode {
    /// Stretch media to fit artboard bounds.
    Stretch,
    /// Repeat/tile media across artboard bounds.
    #[default]
    Tile,
    /// Draw at native size centered without tiling.
    None,
}

/// Carousel transition animation between sub-boards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CarouselAnimation {
    /// Instant cut without animation.
    #[default]
    None,
    /// Cross-fade transition.
    Fade,
    /// Horizontal slide transition.
    SlideX,
    /// Vertical slide transition.
    SlideY,
}

/// Component category matching the Shanhaibi component rail.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WidgetCategory {
    /// Data visualization charts rendered by `digitaltwin-charts`.
    Chart,
    /// Titles, KPI cards, clocks, and marquees.
    Text,
    /// Images, video streams, and tech borders.
    Media,
    /// Interactive tabs, dropdowns, buttons, and switches.
    Control,
    /// 2D GIS maps, flylines, and heatmaps.
    Map,
    /// 3D buildings, equipment, and sensor towers.
    ThreeD,
    /// Network, pipeline, and power topologies.
    Topology,
    /// Composite multi-widget suites.
    Suite,
    /// Basic vector shapes / cuboids.
    #[default]
    Shape,
}

/// Horizontal text alignment inside text widgets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextAlign {
    /// Align left.
    Left,
    /// Align center.
    #[default]
    Center,
    /// Align right.
    Right,
}

/// Border stroke style for widget containers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WidgetBorderStyle {
    /// Solid continuous border.
    #[default]
    Solid,
    /// Dashed border.
    Dashed,
    /// Dotted border.
    Dotted,
    /// No border stroke.
    None,
}

/// Zoom configuration for the editor viewport.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum ZoomMode {
    /// Automatically fit artboard inside viewport.
    #[default]
    Fit,
    /// Explicit zoom percentage (e.g. `100.0`).
    Percent(f32),
}

/// Board-level style and playback settings.
#[derive(Debug, Clone, PartialEq)]
pub struct BoardSettings {
    /// Artboard width in design pixels.
    pub width_px: f32,
    /// Artboard height in design pixels.
    pub height_px: f32,
    /// Fullscreen display scaling mode.
    pub display_mode: DisplayMode,
    /// Internal component layout policy.
    pub layout_mode: LayoutMode,
    /// Letterbox/stage fill color in RGBA `[r, g, b, a]` (default `#000000ff`).
    pub fill_color: [u8; 4],
    /// Whether board background color/media is enabled.
    pub background_enabled: bool,
    /// Artboard background color in RGBA `[r, g, b, a]` (default `#1c222aff`).
    pub background_color: Option<[u8; 4]>,
    /// Optional registered image key for board background media.
    pub background_media_key: Option<String>,
    /// How background media fills the artboard.
    pub background_fill_mode: BackgroundFillMode,
    /// Background blur radius in design pixels.
    pub background_blur_px: f32,
    /// Whether carousel playback is enabled.
    pub carousel_enabled: bool,
    /// Carousel transition animation.
    pub carousel_animation: CarouselAnimation,
    /// Carousel transition duration in seconds.
    pub carousel_duration_sec: f32,
    /// Time each board stays visible in seconds.
    pub carousel_interval_sec: f32,
}

impl Default for BoardSettings {
    fn default() -> Self {
        Self {
            width_px: 1920.0,
            height_px: 1080.0,
            display_mode: DisplayMode::Contain,
            layout_mode: LayoutMode::Static,
            fill_color: [0, 0, 0, 255],
            background_enabled: true,
            background_color: Some([0x1c, 0x22, 0x2a, 255]),
            background_media_key: None,
            background_fill_mode: BackgroundFillMode::Tile,
            background_blur_px: 0.0,
            carousel_enabled: false,
            carousel_animation: CarouselAnimation::None,
            carousel_duration_sec: 1.0,
            carousel_interval_sec: 3.0,
        }
    }
}

/// Visual styling overrides for a component layer.
#[derive(Debug, Clone, PartialEq)]
pub struct WidgetStyle {
    /// Rotation angle in degrees around layer center.
    pub rotation_deg: f32,
    /// Opacity in `[0.0, 1.0]`.
    pub opacity: f32,
    /// Corner radius in design pixels.
    pub border_radius: f32,
    /// Border stroke thickness in design pixels.
    pub border_width: f32,
    /// Optional border color in RGBA.
    pub border_color: Option<[u8; 4]>,
    /// Optional panel fill color in RGBA.
    pub panel_background: Option<[u8; 4]>,
    /// Base font size in design pixels.
    pub font_size: f32,
    /// Border stroke style (`Solid`, `Dashed`, `Dotted`, `None`).
    pub border_style: WidgetBorderStyle,
    /// Optional registered media key for panel background image.
    pub panel_background_media_key: Option<String>,
    /// How panel background image fills the widget bounds.
    pub panel_background_fill_mode: BackgroundFillMode,
    /// Panel background blur radius in design pixels.
    pub panel_background_blur_px: f32,
    /// 3D wrapper X-axis tilt rotation in degrees.
    pub rotate_x_deg: f32,
    /// 3D wrapper Y-axis tilt rotation in degrees.
    pub rotate_y_deg: f32,
    /// Optional 9-slice insets `[top, right, bottom, left]` in design px when panel background fill mode is `Stretch`.
    pub panel_background_nine_patch: Option<[f32; 4]>,
}

impl Default for WidgetStyle {
    fn default() -> Self {
        Self {
            rotation_deg: 0.0,
            opacity: 1.0,
            border_radius: 4.0,
            border_width: 0.0,
            border_color: None,
            panel_background: None,
            font_size: 14.0,
            border_style: WidgetBorderStyle::Solid,
            panel_background_media_key: None,
            panel_background_fill_mode: BackgroundFillMode::Tile,
            panel_background_blur_px: 0.0,
            rotate_x_deg: 0.0,
            rotate_y_deg: 0.0,
            panel_background_nine_patch: None,
        }
    }
}

/// A weighted word displayed by a word-cloud component.
#[derive(Debug, Clone, PartialEq)]
pub struct TextWord {
    /// Visible word.
    pub label: String,
    /// Relative weight used to determine font size.
    pub weight: f64,
}

/// Per-preset interactive and content configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct WidgetConfig {
    /// Primary title text.
    pub title: Option<String>,
    /// Secondary subtitle text.
    pub subtitle: Option<String>,
    /// Primary KPI numeric string.
    pub value: Option<String>,
    /// KPI measurement unit.
    pub unit: Option<String>,
    /// KPI trend text.
    pub trend: Option<String>,
    /// Body or marquee announcement text.
    pub content: Option<String>,
    /// Text horizontal alignment.
    pub text_align: TextAlign,
    /// Selectable tab or dropdown options.
    pub options: Vec<String>,
    /// Selected option index.
    pub active_option: usize,
    /// Switch toggle state.
    pub checked: bool,
    /// Button display label.
    pub button_text: Option<String>,
    /// Clock format specifier.
    pub time_format: Option<String>,
    /// Whether runtime animations are enabled.
    pub animate: bool,
    /// Column headings for table text widgets.
    pub text_columns: Vec<String>,
    /// Cells grouped by table row.
    pub text_rows: Vec<Vec<String>>,
    /// Word-cloud labels and weights.
    pub text_words: Vec<TextWord>,
    /// Whether the trend widget displays its primary value.
    pub text_show_value: bool,
    /// Whether pointer events pass through this layer in runtime/preview modes.
    pub mouse_through: bool,
    /// Whether the 3D scene inside this wrapper should mount/load on startup.
    pub should_load: bool,
    /// Optional registered media key or URL for the outer wrapper cover image.
    pub cover_media_key: Option<String>,
}

impl Default for WidgetConfig {
    fn default() -> Self {
        Self {
            title: None,
            subtitle: None,
            value: None,
            unit: None,
            trend: None,
            content: None,
            text_align: TextAlign::Center,
            options: Vec::new(),
            active_option: 0,
            checked: true,
            button_text: None,
            time_format: None,
            animate: true,
            text_columns: Vec::new(),
            text_rows: Vec::new(),
            text_words: Vec::new(),
            text_show_value: false,
            mouse_through: false,
            should_load: true,
            cover_media_key: None,
        }
    }
}

/// A single component/layer inside a board or 3D scene.
#[derive(Debug, Clone, PartialEq)]
pub struct LayerNode {
    /// Stable unique identifier.
    pub id: String,
    /// User-visible layer name.
    pub name: String,
    /// Optional group identifier shared with sibling layers.
    pub group_id: Option<String>,
    /// Optional parent layer identifier for hierarchical container nesting.
    pub parent_id: Option<String>,
    /// Component category.
    pub category: WidgetCategory,
    /// Specific preset identifier (e.g. `"text-kpi"`, `"media-border"`).
    pub preset_id: Option<String>,
    /// Center in shared world coordinates (`x`, `y`, `z`).
    pub center: [f32; 3],
    /// Dimensions in shared world coordinates (`w`, `h`, `d`).
    pub size: [f32; 3],
    /// Primary accent/fill color in linear/sRGB `[0..1]`.
    pub color: [f32; 3],
    /// Whether this layer is hidden.
    pub hidden: bool,
    /// Whether this layer is locked against canvas drag/pick.
    pub locked: bool,
    /// Extended visual styling.
    pub style: WidgetStyle,
    /// Per-component content/interaction configuration.
    pub widget_config: WidgetConfig,
    /// Whether a `DTCH` chart payload is attached to this layer ID.
    pub has_chart: bool,
    /// Optional embedded 3D WhaleTwin scene rendered inside this 2D component bounds.
    pub twin_scene: Option<Box<BoardLayerStack>>,
    /// Optional per-layer v2 3D extension metadata decoded from `CanvasLayer.node_ext`.
    pub node_ext: Option<Box<TwinNodeExt>>,
}

impl LayerNode {
    /// Returns `true` when this layer is a 3D WhaleTwin (`鲸孪生`) viewport component.
    #[must_use]
    pub fn is_whaletwin(&self) -> bool {
        self.twin_scene.is_some()
            || self
                .preset_id
                .as_deref()
                .is_some_and(|p| p == "3d-whaletwin" || p.starts_with("3d-whaletwin-"))
    }
}

/// One board (sub-board, foreground board, or background board).
#[derive(Debug, Clone, PartialEq)]
pub struct BoardLayerStack {
    /// Board identifier.
    pub id: String,
    /// Board title.
    pub name: String,
    /// 2D board or 3D scene view.
    pub view: SceneView,
    /// 3D camera pose.
    pub camera: CameraPose,
    /// Board settings.
    pub settings: BoardSettings,
    /// Layers sorted bottom-to-top in render z-order.
    pub layers: Vec<LayerNode>,
    /// Optional v2 3D digital-twin document decoded from `CanvasBoard.twin_scene`.
    pub twin_scene_doc: Option<TwinSceneDocument>,
}

impl Default for BoardLayerStack {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: None,
        }
    }
}

/// Animated transition state between two boards in preview/published modes.
#[derive(Debug, Clone, PartialEq)]
pub struct BoardTransition {
    /// Outgoing board snapshot.
    pub previous: BoardLayerStack,
    /// Transition animation kind.
    pub animation: CarouselAnimation,
    /// Total duration in seconds.
    pub duration_sec: f32,
    /// Elapsed seconds in `[0.0, duration_sec]`.
    pub elapsed_sec: f32,
}

/// Complete document state rendered by one Bevy `TwinCanvas` surface.
#[derive(Debug, Clone, PartialEq)]
pub struct CanvasDocument {
    /// Editor vs Preview vs Published mode.
    pub mode: RenderMode,
    /// Which role is currently being edited (`Board`, `Fore`, or `Back`).
    pub active_role: ActiveRole,
    /// Active board being displayed or edited.
    pub active_board: BoardLayerStack,
    /// Optional foreground overlay board.
    pub foreboard: Option<BoardLayerStack>,
    /// Optional background underlay board.
    pub backboard: Option<BoardLayerStack>,
    /// Optional active transition from previous board.
    pub transition: Option<BoardTransition>,
    /// Selected layer IDs (primary selection first).
    pub selected_ids: Vec<String>,
    /// Whether editor grid is visible.
    pub show_grid: bool,
    /// Whether editor rulers are active.
    pub show_rulers: bool,
    /// Editor viewport zoom setting.
    pub zoom: ZoomMode,
    /// Editor/cover viewport pan offset in screen pixels.
    pub pan_offset: [f32; 2],
}

/// Active 3D transform gizmo tool mode (`Q` / `W` / `E` / `R`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GizmoMode {
    /// Camera orbit and model picking only (`Q`).
    Orbit,
    /// 3D XYZ axis arrows and XY/XZ/YZ plane translation handles (`W`).
    #[default]
    Translate,
    /// 3D rotation ring gizmo (`E`).
    Rotate,
    /// 3D axis and uniform scale gizmo (`R`).
    Scale,
}

impl GizmoMode {
    /// Converts a wire discriminant (`0..=3`) into a [`GizmoMode`].
    #[must_use]
    pub const fn from_u8(value: u8) -> Self {
        match value {
            0 => Self::Orbit,
            2 => Self::Rotate,
            3 => Self::Scale,
            _ => Self::Translate,
        }
    }
}

/// Coordinate reference space for 3D transform gizmos.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GizmoSpace {
    /// World coordinate axes (`+X`, `+Y`, `+Z`).
    #[default]
    Global,
    /// Model local axes rotated by the selected model's yaw angle.
    Local,
}

/// Interactive handle on the 3D transform gizmo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GizmoHandle {
    /// X axis handle (red).
    AxisX,
    /// Y axis handle (green).
    AxisY,
    /// Z axis handle (blue).
    AxisZ,
    /// XY plane translation handle (blue square).
    PlaneXY,
    /// XZ plane translation handle (green square).
    PlaneXZ,
    /// YZ plane translation handle (red square).
    PlaneYZ,
    /// X-axis rotation ring handle (red ring).
    RotateX,
    /// Y-axis rotation ring handle (green ring).
    RotateY,
    /// Z-axis rotation ring handle (blue ring).
    RotateZ,
    /// Center uniform scale cube handle.
    ScaleUniform,
}

impl GizmoHandle {
    /// Human-readable Chinese label displayed in hover / drag HUDs.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::AxisX => "X 轴",
            Self::AxisY => "Y 轴",
            Self::AxisZ => "Z 轴",
            Self::PlaneXY => "XY 平面",
            Self::PlaneXZ => "XZ 平面",
            Self::PlaneYZ => "YZ 平面",
            Self::RotateX => "X 轴旋转",
            Self::RotateY => "Y 轴旋转",
            Self::RotateZ => "Z 轴旋转",
            Self::ScaleUniform => "等比缩放",
        }
    }

    /// Returns the rotation axis index (`0 = X`, `1 = Y`, `2 = Z`) for rotation ring handles.
    #[must_use]
    pub const fn rotate_axis(self) -> Option<usize> {
        match self {
            Self::RotateX => Some(0),
            Self::RotateY => Some(1),
            Self::RotateZ => Some(2),
            _ => None,
        }
    }
}

/// Standard camera view alignment presets triggered by the 3D orientation gizmo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CameraViewPreset {
    /// Default 3/4 perspective view.
    Perspective,
    /// Right view (`+X`).
    Right,
    /// Left view (`-X`).
    Left,
    /// Top view (`+Y`).
    Top,
    /// Bottom view (`-Y`).
    Bottom,
    /// Front view (`+Z`).
    Front,
    /// Back view (`-Z`).
    Back,
}

impl CameraViewPreset {
    /// Converts a wire discriminant (`0..=6`) into a [`CameraViewPreset`].
    #[must_use]
    pub const fn from_u8(value: u8) -> Self {
        match value {
            1 => Self::Right,
            2 => Self::Left,
            3 => Self::Top,
            4 => Self::Bottom,
            5 => Self::Front,
            6 => Self::Back,
            _ => Self::Perspective,
        }
    }
}
