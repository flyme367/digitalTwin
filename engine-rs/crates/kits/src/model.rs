//! Typed kit snapshots decoded from `DTKT` FlatBuffers buffers.

use std::collections::BTreeMap;

use flatbuffers::VerifierOptions;

use crate::kit_generated as wire;
pub use crate::kit_generated::{
    KitAlign, KitBorderStyle, KitImageFit, KitKind, KitShapeKind, KitTabPosition, KitVAlign,
};

const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_ITEMS: usize = 256;
const MAX_ROWS: usize = 256;
const MAX_COLS: usize = 32;
const MAX_STOPS: usize = 16;
const MAX_TEXT: usize = 4096;
const MAX_SCENE3D_DEPTH: usize = 48;

/// File/folder/element descriptor inside a `KitKind::Scene3D` option map.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct KitOptFile {
    pub opt_type: String,
    pub relative_path: String,
    pub element_path: String,
    pub relative_dir: String,
}

/// Strongly-typed option value inside a `DTKT` `KitKind::Scene3D` piece or scene.
#[derive(Debug, Clone, PartialEq)]
pub enum KitOptValue {
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    File(KitOptFile),
    Vec(Vec<KitOptValue>),
    Map(BTreeMap<String, KitOptValue>),
}

/// One recursive piece node inside a `KitKind::Scene3D` city-builder tree.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct KitPiece3d {
    pub uid: Option<String>,
    pub name: Option<String>,
    pub piece_type: String,
    pub options: BTreeMap<String, KitOptValue>,
    pub states_options: BTreeMap<String, BTreeMap<String, KitOptValue>>,
    pub pieces: Vec<KitPiece3d>,
}

/// Native `KitKind::Scene3D` tree decoded from `DTKT` `KitSnapshot.scene3d`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct KitScene3d {
    pub widget_type: String,
    pub base_assets_url: Option<String>,
    pub options: BTreeMap<String, KitOptValue>,
    pub pieces: Vec<KitPiece3d>,
}

/// Pixel insets for 9-slice (`NinePatch`) background scaling.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct KitNinePatch {
    /// Top inset in source texture pixels.
    pub top: f32,
    /// Right inset in source texture pixels.
    pub right: f32,
    /// Bottom inset in source texture pixels.
    pub bottom: f32,
    /// Left inset in source texture pixels.
    pub left: f32,
}

/// One color stop along a linear gradient fill.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct KitGradientStop {
    /// Packed `0xRRGGBBAA` color.
    pub color: u32,
    /// Normalized position along the gradient axis in `[0.0, 1.0]`.
    pub position: f32,
}

/// Fill, texture, gradient, and border style for a kit box or element.
/// Sentinel angle value in `KitFillStyle.gradient_angle_deg` indicating a radial gradient (`DEF-BOARD-24`).
pub const RADIAL_GRADIENT_ANGLE_SENTINEL: f32 = -9999.0;

#[inline]
#[must_use]
pub fn is_radial_gradient_angle(angle_deg: f32) -> bool {
    angle_deg <= -9000.0
}

#[derive(Debug, Clone, PartialEq)]
pub struct KitFillStyle {
    /// Packed `0xRRGGBBAA` solid background color (`0` = transparent).
    pub bg_color: u32,
    /// Linear gradient angle in CSS degrees (`0` = bottom-to-top, `90` = left-to-right, `180` = top-to-bottom).
    pub gradient_angle_deg: f32,
    /// Linear gradient stops sorted by `position`.
    pub gradient_stops: Vec<KitGradientStop>,
    /// Texture key in the canvas texture registry for background image fills.
    pub bg_image_key: String,
    /// How `bg_image_key` fits the target rectangle.
    pub bg_fit: KitImageFit,
    /// Source texture pixel insets when `bg_fit == KitImageFit::NinePatch`.
    pub nine_patch: KitNinePatch,
    /// Packed `0xRRGGBBAA` border stroke color.
    pub border_color: u32,
    /// Border width in design pixels.
    pub border_width: f32,
    /// Border stroke pattern (`Solid`, `Dashed`, `Dotted`, `None`).
    pub border_style: KitBorderStyle,
    /// Corner radius in design pixels.
    pub border_radius: f32,
}

impl Default for KitFillStyle {
    fn default() -> Self {
        Self {
            bg_color: 0,
            gradient_angle_deg: 0.0,
            gradient_stops: Vec::new(),
            bg_image_key: String::new(),
            bg_fit: KitImageFit::Stretch,
            nine_patch: KitNinePatch::default(),
            border_color: 0,
            border_width: 0.0,
            border_style: KitBorderStyle::Solid,
            border_radius: 0.0,
        }
    }
}

/// Text font, alignment, decoration, and glow/shadow styling.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KitTextStyle {
    /// Font size in design pixels.
    pub size: f32,
    /// Packed `0xRRGGBBAA` text color.
    pub color: u32,
    /// Synthetic bold weight.
    pub bold: bool,
    /// Italic styling.
    pub italic: bool,
    /// Underline decoration.
    pub underline: bool,
    /// Strikethrough decoration.
    pub strike: bool,
    /// Extra letter spacing in design pixels.
    pub letter_spacing: f32,
    /// Line height multiplier.
    pub line_height: f32,
    /// Horizontal alignment.
    pub align: KitAlign,
    /// Vertical alignment.
    pub v_align: KitVAlign,
    /// Packed `0xRRGGBBAA` text glow/shadow color (`0` = disabled).
    pub glow_color: u32,
    /// Glow blur radius in design pixels.
    pub glow_blur: f32,
    /// Shadow horizontal offset in design pixels.
    pub offset_x: f32,
    /// Shadow vertical offset in design pixels.
    pub offset_y: f32,
}

impl Default for KitTextStyle {
    fn default() -> Self {
        Self {
            size: 14.0,
            color: 0xffff_ffff,
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            letter_spacing: 0.0,
            line_height: 1.2,
            align: KitAlign::Center,
            v_align: KitVAlign::Middle,
            glow_color: 0,
            glow_blur: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
        }
    }
}

/// Optional fill/text overrides applied on hover or active states.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct KitButtonStateStyle {
    /// Optional fill overrides.
    pub fill: Option<KitFillStyle>,
    /// Optional text overrides.
    pub text: Option<KitTextStyle>,
}

/// One item entry used by `ButtonGroup`, `PanelTab`, `List`, or `Card`.
#[derive(Debug, Clone, PartialEq)]
pub struct KitItem {
    /// Primary item text.
    pub label: String,
    /// Secondary value text.
    pub value: String,
    /// Optional texture key for item icon.
    pub icon_key: String,
    /// Whether this item is explicitly selected.
    pub selected: bool,
    /// Optional progress ratio in `[0.0, 1.0]`, or `-1.0` if absent.
    pub ratio: f32,
    /// Packed `0xRRGGBBAA` item accent color (`0` = inherit).
    pub color: u32,
}

impl Default for KitItem {
    fn default() -> Self {
        Self {
            label: String::new(),
            value: String::new(),
            icon_key: String::new(),
            selected: false,
            ratio: -1.0,
            color: 0,
        }
    }
}

/// One row of cell strings inside a kit table.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct KitTableRow {
    /// Cell strings aligned with `table_columns`.
    pub cells: Vec<String>,
}

/// Decoded, bounds-checked `DTKT` kit snapshot ready for Bevy/egui painting.
#[derive(Debug, Clone, PartialEq)]
pub struct KitVisual {
    /// Kit widget visual kind.
    pub kind: KitKind,
    /// Authoring design width in pixels.
    pub design_width: f32,
    /// Authoring design height in pixels.
    pub design_height: f32,
    /// Whether the widget paints on screen.
    pub visible: bool,
    /// When `true`, pointer hit-testing and click emission are skipped.
    pub pass_through: bool,
    /// Container fill, texture/9-slice, gradient, and border style.
    pub fill: KitFillStyle,
    /// Primary text style.
    pub text_style: KitTextStyle,
    /// Primary display text or title.
    pub text: String,
    /// Secondary subtitle or descriptive text.
    pub subtext: String,
    /// Primary metric or numeric value text.
    pub value: String,
    /// Metric unit suffix.
    pub unit: String,
    /// Optional unit text style override.
    pub unit_style: Option<KitTextStyle>,
    /// Optional hover state style override.
    pub hover_style: Option<KitButtonStateStyle>,
    /// Optional active/selected state style override.
    pub active_style: Option<KitButtonStateStyle>,
    /// Toggle/checked state.
    pub checked: bool,
    /// Force hover appearance.
    pub show_hover: bool,
    /// Enable/force selected appearance and toggle semantics.
    pub show_selected: bool,
    /// Items for `ButtonGroup`, `PanelTab`, `List`, and `Card`.
    pub items: Vec<KitItem>,
    /// Active item/tab index.
    pub active_index: usize,
    /// Grid row count for `ButtonGroup`.
    pub rows_count: usize,
    /// Grid column count for `ButtonGroup`.
    pub cols_count: usize,
    /// Horizontal gap between grid items in design pixels.
    pub item_gap_x: f32,
    /// Vertical gap between grid/list items in design pixels.
    pub item_gap_y: f32,
    /// Tab bar placement for `PanelTab`.
    pub tab_position: KitTabPosition,
    /// Individual tab width (used for `Left`/`Right` tabs or sizing).
    pub tab_width: f32,
    /// Individual tab height (used for `Top`/`Bottom` tabs or sizing).
    pub tab_height: f32,
    /// Packed `0xRRGGBBAA` backdrop mask color for `Popup`.
    pub mask_color: u32,
    /// Weather city name.
    pub weather_city: String,
    /// Weather condition label.
    pub weather_condition: String,
    /// Weather temperature display text.
    pub weather_temp: String,
    /// Weather wind speed/direction text.
    pub weather_wind: String,
    /// Texture key for weather icon.
    pub weather_icon_key: String,
    /// Stack weather layout vertically when `true`.
    pub weather_column: bool,
    /// Reverse weather layout order when `true`.
    pub weather_reverse: bool,
    /// Weather icon size in design pixels.
    pub weather_icon_size: f32,
    /// Table column headers.
    pub table_columns: Vec<String>,
    /// Table data rows.
    pub table_rows: Vec<KitTableRow>,
    /// Whether to prepend a 1-based index column.
    pub table_show_index: bool,
    /// Heading label for the index column.
    pub table_index_title: String,
    /// Table header height in design pixels.
    pub table_header_height: f32,
    /// Table row height in design pixels.
    pub table_row_height: f32,
    /// Vertical gap between table rows in design pixels.
    pub table_row_gap: f32,
    /// Optional table header fill override.
    pub table_header_fill: Option<KitFillStyle>,
    /// Optional table header text style override.
    pub table_header_text: Option<KitTextStyle>,
    /// Packed `0xRRGGBBAA` odd row background color (`0` = transparent).
    pub table_odd_bg: u32,
    /// Packed `0xRRGGBBAA` even row background color (`0` = transparent).
    pub table_even_bg: u32,
    /// Packed `0xRRGGBBAA` table grid/divider line color (`0` = none).
    pub table_grid_color: u32,
    /// Render `Text` value digits as flip-counter tiles when `true`.
    pub flip_digits: bool,
    /// Trend direction (`-1` down, `0` flat, `1` up).
    pub trend_direction: i8,
    /// Vector shape kind for `Graphical`.
    pub shape_kind: KitShapeKind,
    /// Active 0-based page index when paginated.
    pub page_index: usize,
    /// Total page count (`>= 1`).
    pub page_count: usize,
    /// Whether to show pager controls on `Table` or `List`.
    pub show_pager: bool,
    /// Force single-line layout without wrapping for `Text` kits.
    pub single_line: bool,
    /// Optional idle/unselected item fill style for `ButtonGroup`.
    pub item_default_fill: Option<KitFillStyle>,
    /// Texture key for the floating center element in `MainVisual`.
    pub main_element_image_key: String,
    /// Design width of the center element in `MainVisual`.
    pub main_element_width: f32,
    /// Design height of the center element in `MainVisual`.
    pub main_element_height: f32,
    /// Horizontal offset of the center element in `MainVisual` design pixels.
    pub main_element_offset_x: f32,
    /// Vertical offset of the center element in `MainVisual` design pixels.
    pub main_element_offset_y: f32,
    /// Floating KPI callouts around the `MainVisual` centerpiece.
    pub kpi_items: Vec<KitItem>,
    /// Optional text style override for `MainVisual` KPI titles.
    pub kpi_title_style: Option<KitTextStyle>,
    /// Optional text style override for `MainVisual` KPI values.
    pub kpi_value_style: Option<KitTextStyle>,
    /// Optional backdrop texture key for `MainVisual` rotating menu cards.
    pub menu_bg_image_key: String,
    /// Optional icon texture key for `MainVisual` rotating menu cards.
    pub menu_icon_key: String,
    /// Carousel orbit speed in `MainVisual`.
    pub animation_speed: f32,
    /// Whether idle bob/orbit animation is enabled in `MainVisual`.
    pub animate_enabled: bool,
    /// Minimum numeric value for slider/progress controls.
    pub control_min: f64,
    /// Maximum numeric value for slider/progress controls.
    pub control_max: f64,
    /// Current numeric value for slider/progress/time controls.
    pub control_value: f64,
    /// Normalized ratio `[0.0, 1.0]` for slider/progress/time-scale controls.
    pub control_ratio: f32,
    /// Packed boolean option flags for control variants.
    pub control_flags: u32,
    /// Secondary corner radius (thumb/swatch/box) in design pixels.
    pub control_radius: f32,
    /// Secondary element size (thumb/checkbox/swatch/cursor/icon) in design pixels.
    pub control_size: f32,
    /// Secondary border width (swatch/checkbox/switch/scale) in design pixels.
    pub control_border_width: f32,
    /// Horizontal offset / left inset in design pixels.
    pub control_offset_x: f32,
    /// Vertical offset / right inset in design pixels.
    pub control_offset_y: f32,
    /// Top padding in design pixels.
    pub control_pad_top: f32,
    /// Right padding in design pixels.
    pub control_pad_right: f32,
    /// Bottom padding in design pixels.
    pub control_pad_bottom: f32,
    /// Left padding in design pixels.
    pub control_pad_left: f32,
    /// Calendar year (e.g. 2026).
    pub cal_year: u16,
    /// Calendar month `1..=12`.
    pub cal_month: u8,
    /// Weekday (`0..=6`, Sunday = 0) of day 1 of `cal_month`.
    pub cal_first_weekday: u8,
    /// Number of days in `cal_month` (`28..=31`).
    pub cal_days_in_month: u8,
    /// Current day of month (`1..=31`).
    pub cal_today: u8,
    /// Optional native 3D city-builder scene tree for `KitKind::Scene3D`.
    pub scene3d: Option<KitScene3d>,
    /// Custom SVG path `d` attribute for `KitShapeKind::Svg` (`DEF-SHAPE-01`).
    pub shape_svg_path: String,
    /// Draw an arrowhead at the start of a `KitShapeKind::Line`.
    pub shape_line_arrow_start: bool,
    /// Draw an arrowhead at the end of a `KitShapeKind::Line`.
    pub shape_line_arrow_end: bool,
    /// Display animation kind (`0=none, 1=pulse, 2=breathe, 3=flash, 4=rotate, 5=flow`).
    pub shape_anim_kind: u8,
}

impl Default for KitVisual {
    fn default() -> Self {
        Self {
            kind: KitKind::Panel,
            design_width: 300.0,
            design_height: 64.0,
            visible: true,
            pass_through: false,
            fill: KitFillStyle::default(),
            text_style: KitTextStyle::default(),
            text: String::new(),
            subtext: String::new(),
            value: String::new(),
            unit: String::new(),
            unit_style: None,
            hover_style: None,
            active_style: None,
            checked: false,
            show_hover: false,
            show_selected: false,
            items: Vec::new(),
            active_index: 0,
            rows_count: 1,
            cols_count: 1,
            item_gap_x: 8.0,
            item_gap_y: 8.0,
            tab_position: KitTabPosition::Top,
            tab_width: 80.0,
            tab_height: 32.0,
            mask_color: 0,
            weather_city: String::new(),
            weather_condition: String::new(),
            weather_temp: String::new(),
            weather_wind: String::new(),
            weather_icon_key: String::new(),
            weather_column: false,
            weather_reverse: false,
            weather_icon_size: 48.0,
            table_columns: Vec::new(),
            table_rows: Vec::new(),
            table_show_index: false,
            table_index_title: String::new(),
            table_header_height: 32.0,
            table_row_height: 30.0,
            table_row_gap: 0.0,
            table_header_fill: None,
            table_header_text: None,
            table_odd_bg: 0,
            table_even_bg: 0,
            table_grid_color: 0,
            flip_digits: false,
            trend_direction: 0,
            shape_kind: KitShapeKind::Rect,
            page_index: 0,
            page_count: 1,
            show_pager: false,
            single_line: false,
            item_default_fill: None,
            main_element_image_key: String::new(),
            main_element_width: 260.0,
            main_element_height: 260.0,
            main_element_offset_x: 0.0,
            main_element_offset_y: 0.0,
            kpi_items: Vec::new(),
            kpi_title_style: None,
            kpi_value_style: None,
            menu_bg_image_key: String::new(),
            menu_icon_key: String::new(),
            animation_speed: 15.0,
            animate_enabled: true,
            control_min: 0.0,
            control_max: 100.0,
            control_value: 0.0,
            control_ratio: 0.0,
            control_flags: 0,
            control_radius: 0.0,
            control_size: 0.0,
            control_border_width: 0.0,
            control_offset_x: 0.0,
            control_offset_y: 0.0,
            control_pad_top: 0.0,
            control_pad_right: 0.0,
            control_pad_bottom: 0.0,
            control_pad_left: 0.0,
            cal_year: 2026,
            cal_month: 1,
            cal_first_weekday: 0,
            cal_days_in_month: 30,
            cal_today: 1,
            scene3d: None,
            shape_svg_path: String::new(),
            shape_line_arrow_start: false,
            shape_line_arrow_end: false,
            shape_anim_kind: 0,
        }
    }
}

fn bounded_str(value: &str) -> String {
    value.chars().take(MAX_TEXT).collect()
}

fn bounded_opt_str(value: Option<&str>) -> String {
    value.map_or_else(String::new, bounded_str)
}

fn u32_to_usize(value: u32) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

fn finite(value: f32, fallback: f32) -> f32 {
    if value.is_finite() { value } else { fallback }
}

fn decode_fill(fill: wire::KitFillStyle<'_>) -> KitFillStyle {
    let mut stops: Vec<KitGradientStop> = fill
        .gradient_stops()
        .into_iter()
        .flatten()
        .take(MAX_STOPS)
        .map(|stop| KitGradientStop {
            color: stop.color(),
            position: finite(stop.position(), 0.0).clamp(0.0, 1.0),
        })
        .collect();
    stops.sort_by(|a, b| a.position.total_cmp(&b.position));

    let nine_patch = fill
        .nine_patch()
        .map_or_else(KitNinePatch::default, |np| KitNinePatch {
            top: finite(np.top(), 0.0).clamp(0.0, 4096.0),
            right: finite(np.right(), 0.0).clamp(0.0, 4096.0),
            bottom: finite(np.bottom(), 0.0).clamp(0.0, 4096.0),
            left: finite(np.left(), 0.0).clamp(0.0, 4096.0),
        });

    let bg_fit = if fill.bg_fit().variant_name().is_some() {
        fill.bg_fit()
    } else {
        KitImageFit::Stretch
    };
    let border_style = if fill.border_style().variant_name().is_some() {
        fill.border_style()
    } else {
        KitBorderStyle::Solid
    };

    KitFillStyle {
        bg_color: fill.bg_color(),
        gradient_angle_deg: {
            let raw = finite(fill.gradient_angle_deg(), 0.0);
            if is_radial_gradient_angle(raw) {
                RADIAL_GRADIENT_ANGLE_SENTINEL
            } else {
                raw.clamp(-3600.0, 3600.0)
            }
        },
        gradient_stops: stops,
        bg_image_key: bounded_opt_str(fill.bg_image_key()),
        bg_fit,
        nine_patch,
        border_color: fill.border_color(),
        border_width: finite(fill.border_width(), 0.0).clamp(0.0, 64.0),
        border_style,
        border_radius: finite(fill.border_radius(), 0.0).clamp(0.0, 1024.0),
    }
}

fn decode_text_style(style: wire::KitTextStyle<'_>) -> KitTextStyle {
    let align = if style.align().variant_name().is_some() {
        style.align()
    } else {
        KitAlign::Center
    };
    let v_align = if style.v_align().variant_name().is_some() {
        style.v_align()
    } else {
        KitVAlign::Middle
    };
    KitTextStyle {
        size: finite(style.size(), 14.0).clamp(1.0, 512.0),
        color: style.color(),
        bold: style.bold(),
        italic: style.italic(),
        underline: style.underline(),
        strike: style.strike(),
        letter_spacing: finite(style.letter_spacing(), 0.0).clamp(-64.0, 256.0),
        line_height: finite(style.line_height(), 1.2).clamp(0.5, 10.0),
        align,
        v_align,
        glow_color: style.glow_color(),
        glow_blur: finite(style.glow_blur(), 0.0).clamp(0.0, 128.0),
        offset_x: finite(style.offset_x(), 0.0).clamp(-256.0, 256.0),
        offset_y: finite(style.offset_y(), 0.0).clamp(-256.0, 256.0),
    }
}

fn decode_button_state(state: wire::KitButtonStateStyle<'_>) -> KitButtonStateStyle {
    KitButtonStateStyle {
        fill: state.fill().map(decode_fill),
        text: state.text().map(decode_text_style),
    }
}

fn decode_kit_items(
    raw: Option<flatbuffers::Vector<'_, flatbuffers::ForwardsUOffset<wire::KitItem<'_>>>>,
) -> Vec<KitItem> {
    raw.into_iter()
        .flatten()
        .take(MAX_ITEMS)
        .map(|item| {
            let ratio = item.ratio();
            let clamped_ratio = if ratio.is_finite() && ratio >= 0.0 {
                ratio.clamp(0.0, 1.0)
            } else {
                -1.0
            };
            KitItem {
                label: bounded_opt_str(item.label()),
                value: bounded_opt_str(item.value()),
                icon_key: bounded_opt_str(item.icon_key()),
                selected: item.selected(),
                ratio: clamped_ratio,
                color: item.color(),
            }
        })
        .collect()
}

fn decode_kit_opt_value(
    kind: wire::KitOptValue,
    table: Option<flatbuffers::Table<'_>>,
    depth: usize,
) -> Result<Option<KitOptValue>, String> {
    if depth > MAX_SCENE3D_DEPTH {
        return Err("kit scene3d option nesting exceeds maximum depth".into());
    }
    let Some(table) = table else {
        return Ok(None);
    };
    match kind {
        wire::KitOptValue::NONE => Ok(None),
        wire::KitOptValue::KitOptBool => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptBool::init_from_table(table) };
            Ok(Some(KitOptValue::Bool(v.val())))
        }
        wire::KitOptValue::KitOptInt => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptInt::init_from_table(table) };
            Ok(Some(KitOptValue::Int(v.val())))
        }
        wire::KitOptValue::KitOptFloat => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptFloat::init_from_table(table) };
            let f = v.val();
            Ok(Some(KitOptValue::Float(if f.is_finite() {
                f
            } else {
                0.0
            })))
        }
        wire::KitOptValue::KitOptStr => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptStr::init_from_table(table) };
            Ok(Some(KitOptValue::Str(
                v.val().unwrap_or_default().to_owned(),
            )))
        }
        wire::KitOptValue::KitOptFile => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptFile::init_from_table(table) };
            Ok(Some(KitOptValue::File(KitOptFile {
                opt_type: v.opt_type().unwrap_or_default().to_owned(),
                relative_path: v.relative_path().unwrap_or_default().to_owned(),
                element_path: v.element_path().unwrap_or_default().to_owned(),
                relative_dir: v.relative_dir().unwrap_or_default().to_owned(),
            })))
        }
        wire::KitOptValue::KitOptVec => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptVec::init_from_table(table) };
            let mut out = Vec::new();
            if let Some(items) = v.items() {
                out.reserve(items.len());
                for item in items.iter() {
                    if let Some(decoded) =
                        decode_kit_opt_value(item.val_type(), item.val(), depth + 1)?
                    {
                        out.push(decoded);
                    }
                }
            }
            Ok(Some(KitOptValue::Vec(out)))
        }
        wire::KitOptValue::KitOptMap => {
            // SAFETY: kind discriminator verified by FlatBuffers verifier.
            let v = unsafe { wire::KitOptMap::init_from_table(table) };
            let map = decode_kit_options(v.entries(), depth + 1)?;
            Ok(Some(KitOptValue::Map(map)))
        }
        _ => Err("unrecognized KitOptValue union variant".into()),
    }
}

fn decode_kit_options(
    raw: Option<flatbuffers::Vector<'_, flatbuffers::ForwardsUOffset<wire::KitOptionEntry<'_>>>>,
    depth: usize,
) -> Result<BTreeMap<String, KitOptValue>, String> {
    if depth > MAX_SCENE3D_DEPTH {
        return Err("kit scene3d option map exceeds maximum depth".into());
    }
    let mut map = BTreeMap::new();
    if let Some(entries) = raw {
        for entry in entries.iter() {
            if let Some(val) = decode_kit_opt_value(entry.val_type(), entry.val(), depth + 1)? {
                map.insert(entry.key().to_owned(), val);
            }
        }
    }
    Ok(map)
}

fn decode_kit_piece3d(piece: wire::KitPiece3d<'_>, depth: usize) -> Result<KitPiece3d, String> {
    if depth > MAX_SCENE3D_DEPTH {
        return Err("kit scene3d piece hierarchy exceeds maximum depth".into());
    }
    let options = decode_kit_options(piece.options(), depth + 1)?;
    let mut states_options = BTreeMap::new();
    if let Some(states) = piece.states_options() {
        for st in states.iter() {
            let state_map = decode_kit_options(st.options(), depth + 1)?;
            states_options.insert(st.state_key().to_owned(), state_map);
        }
    }
    let mut children = Vec::new();
    if let Some(raw_children) = piece.pieces() {
        children.reserve(raw_children.len());
        for child in raw_children.iter() {
            children.push(decode_kit_piece3d(child, depth + 1)?);
        }
    }
    Ok(KitPiece3d {
        uid: piece.uid().filter(|s| !s.is_empty()).map(str::to_owned),
        name: piece.name().filter(|s| !s.is_empty()).map(str::to_owned),
        piece_type: piece.piece_type().to_owned(),
        options,
        states_options,
        pieces: children,
    })
}

fn decode_kit_scene3d(scene: wire::KitScene3d<'_>) -> Result<KitScene3d, String> {
    let options = decode_kit_options(scene.options(), 0)?;
    let mut pieces = Vec::new();
    if let Some(raw_pieces) = scene.pieces() {
        pieces.reserve(raw_pieces.len());
        for piece in raw_pieces.iter() {
            pieces.push(decode_kit_piece3d(piece, 0)?);
        }
    }
    Ok(KitScene3d {
        widget_type: scene.widget_type().to_owned(),
        base_assets_url: scene
            .base_assets_url()
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        options,
        pieces,
    })
}

/// Verify and decode a bounded `DTKT` FlatBuffers kit snapshot.
///
/// # Errors
/// Returns an error when the buffer header, FlatBuffers layout, or `KitKind` is invalid.
pub fn decode_kit(bytes: &[u8]) -> Result<KitVisual, String> {
    if !(8..=MAX_BYTES).contains(&bytes.len()) || !wire::kit_snapshot_buffer_has_identifier(bytes) {
        return Err("invalid DTKT kit snapshot".into());
    }
    digitaltwin_protocol::validate_dtkt_blob(bytes).map_err(|err| err.to_string())?;
    let options = VerifierOptions {
        max_depth: 64,
        max_tables: 16_384,
        max_apparent_size: MAX_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = wire::root_as_kit_snapshot_with_opts(&options, bytes)
        .map_err(|error| format!("invalid kit FlatBuffers payload: {error}"))?;
    if snapshot.kind().variant_name().is_none() {
        return Err("unrecognized kit kind".into());
    }

    let tab_position = if snapshot.tab_position().variant_name().is_some() {
        snapshot.tab_position()
    } else {
        KitTabPosition::Top
    };
    let shape_kind = if snapshot.shape_kind().variant_name().is_some() {
        snapshot.shape_kind()
    } else {
        KitShapeKind::Rect
    };

    let items = decode_kit_items(snapshot.items());
    let kpi_items = decode_kit_items(snapshot.kpi_items());

    let table_columns: Vec<String> = snapshot
        .table_columns()
        .into_iter()
        .flatten()
        .take(MAX_COLS)
        .map(bounded_str)
        .collect();

    let table_rows: Vec<KitTableRow> = snapshot
        .table_rows()
        .into_iter()
        .flatten()
        .take(MAX_ROWS)
        .map(|row| KitTableRow {
            cells: row
                .cells()
                .into_iter()
                .flatten()
                .take(MAX_COLS)
                .map(bounded_str)
                .collect(),
        })
        .collect();

    let page_count = u32_to_usize(snapshot.page_count()).max(1);
    let page_index = u32_to_usize(snapshot.page_index()).min(page_count - 1);

    Ok(KitVisual {
        kind: snapshot.kind(),
        design_width: finite(snapshot.design_width(), 300.0).clamp(1.0, 16_384.0),
        design_height: finite(snapshot.design_height(), 64.0).clamp(1.0, 16_384.0),
        visible: snapshot.visible(),
        pass_through: snapshot.pass_through(),
        fill: snapshot
            .fill()
            .map_or_else(KitFillStyle::default, decode_fill),
        text_style: snapshot
            .text_style()
            .map_or_else(KitTextStyle::default, decode_text_style),
        text: bounded_opt_str(snapshot.text()),
        subtext: bounded_opt_str(snapshot.subtext()),
        value: bounded_opt_str(snapshot.value()),
        unit: bounded_opt_str(snapshot.unit()),
        unit_style: snapshot.unit_style().map(decode_text_style),
        hover_style: snapshot.hover_style().map(decode_button_state),
        active_style: snapshot.active_style().map(decode_button_state),
        checked: snapshot.checked(),
        show_hover: snapshot.show_hover(),
        show_selected: snapshot.show_selected(),
        items,
        active_index: u32_to_usize(snapshot.active_index()),
        rows_count: u32_to_usize(snapshot.rows_count()).clamp(1, MAX_ITEMS),
        cols_count: u32_to_usize(snapshot.cols_count()).clamp(1, MAX_ITEMS),
        item_gap_x: finite(snapshot.item_gap_x(), 8.0).clamp(0.0, 512.0),
        item_gap_y: finite(snapshot.item_gap_y(), 8.0).clamp(0.0, 512.0),
        tab_position,
        tab_width: finite(snapshot.tab_width(), 80.0).clamp(4.0, 2048.0),
        tab_height: finite(snapshot.tab_height(), 32.0).clamp(4.0, 2048.0),
        mask_color: snapshot.mask_color(),
        weather_city: bounded_opt_str(snapshot.weather_city()),
        weather_condition: bounded_opt_str(snapshot.weather_condition()),
        weather_temp: bounded_opt_str(snapshot.weather_temp()),
        weather_wind: bounded_opt_str(snapshot.weather_wind()),
        weather_icon_key: bounded_opt_str(snapshot.weather_icon_key()),
        weather_column: snapshot.weather_column(),
        weather_reverse: snapshot.weather_reverse(),
        weather_icon_size: finite(snapshot.weather_icon_size(), 48.0).clamp(4.0, 512.0),
        table_columns,
        table_rows,
        table_show_index: snapshot.table_show_index(),
        table_index_title: bounded_opt_str(snapshot.table_index_title()),
        table_header_height: finite(snapshot.table_header_height(), 32.0).clamp(4.0, 512.0),
        table_row_height: finite(snapshot.table_row_height(), 30.0).clamp(4.0, 512.0),
        table_row_gap: finite(snapshot.table_row_gap(), 0.0).clamp(0.0, 256.0),
        table_header_fill: snapshot.table_header_fill().map(decode_fill),
        table_header_text: snapshot.table_header_text().map(decode_text_style),
        table_odd_bg: snapshot.table_odd_bg(),
        table_even_bg: snapshot.table_even_bg(),
        table_grid_color: snapshot.table_grid_color(),
        flip_digits: snapshot.flip_digits(),
        trend_direction: snapshot.trend_direction().clamp(-1, 1),
        shape_kind,
        page_index,
        page_count,
        show_pager: snapshot.show_pager(),
        single_line: snapshot.single_line(),
        item_default_fill: snapshot.item_default_fill().map(decode_fill),
        main_element_image_key: bounded_opt_str(snapshot.main_element_image_key()),
        main_element_width: finite(snapshot.main_element_width(), 260.0).clamp(1.0, 16_384.0),
        main_element_height: finite(snapshot.main_element_height(), 260.0).clamp(1.0, 16_384.0),
        main_element_offset_x: finite(snapshot.main_element_offset_x(), 0.0)
            .clamp(-16_384.0, 16_384.0),
        main_element_offset_y: finite(snapshot.main_element_offset_y(), 0.0)
            .clamp(-16_384.0, 16_384.0),
        kpi_items,
        kpi_title_style: snapshot.kpi_title_style().map(decode_text_style),
        kpi_value_style: snapshot.kpi_value_style().map(decode_text_style),
        menu_bg_image_key: bounded_opt_str(snapshot.menu_bg_image_key()),
        menu_icon_key: bounded_opt_str(snapshot.menu_icon_key()),
        animation_speed: finite(snapshot.animation_speed(), 15.0).clamp(0.0, 360.0),
        animate_enabled: snapshot.animate_enabled(),
        control_min: if snapshot.control_min().is_finite() {
            snapshot.control_min().clamp(-1.0e12, 1.0e12)
        } else {
            0.0
        },
        control_max: if snapshot.control_max().is_finite() {
            snapshot.control_max().clamp(-1.0e12, 1.0e12)
        } else {
            100.0
        },
        control_value: if snapshot.control_value().is_finite() {
            snapshot.control_value().clamp(-1.0e12, 1.0e12)
        } else {
            0.0
        },
        control_ratio: finite(snapshot.control_ratio(), 0.0).clamp(0.0, 1.0),
        control_flags: snapshot.control_flags(),
        control_radius: finite(snapshot.control_radius(), 0.0).clamp(0.0, 512.0),
        control_size: finite(snapshot.control_size(), 0.0).clamp(0.0, 512.0),
        control_border_width: finite(snapshot.control_border_width(), 0.0).clamp(0.0, 64.0),
        control_offset_x: finite(snapshot.control_offset_x(), 0.0).clamp(-2048.0, 2048.0),
        control_offset_y: finite(snapshot.control_offset_y(), 0.0).clamp(-2048.0, 2048.0),
        control_pad_top: finite(snapshot.control_pad_top(), 0.0).clamp(0.0, 512.0),
        control_pad_right: finite(snapshot.control_pad_right(), 0.0).clamp(0.0, 512.0),
        control_pad_bottom: finite(snapshot.control_pad_bottom(), 0.0).clamp(0.0, 512.0),
        control_pad_left: finite(snapshot.control_pad_left(), 0.0).clamp(0.0, 512.0),
        cal_year: snapshot.cal_year(),
        cal_month: snapshot.cal_month().clamp(1, 12),
        cal_first_weekday: snapshot.cal_first_weekday().min(6),
        cal_days_in_month: snapshot.cal_days_in_month().clamp(28, 31),
        cal_today: snapshot.cal_today().clamp(1, 31),
        scene3d: snapshot.scene3d().map(decode_kit_scene3d).transpose()?,
        shape_svg_path: bounded_opt_str(snapshot.shape_svg_path()),
        shape_line_arrow_start: snapshot.shape_line_arrow_start(),
        shape_line_arrow_end: snapshot.shape_line_arrow_end(),
        shape_anim_kind: snapshot.shape_anim_kind(),
    })
}

#[cfg(test)]
mod tests {
    use flatbuffers::FlatBufferBuilder;

    use crate::kit_generated as wire;
    use crate::model::{KitImageFit, KitKind, decode_kit};

    #[test]
    fn decodes_dtkt_snapshot_and_clamps_bounds() {
        let mut fbb = FlatBufferBuilder::new();
        let bg_key = fbb.create_string("panel::bg");
        let text = fbb.create_string("监控面板");
        let col1 = fbb.create_string("时间");
        let col2 = fbb.create_string("状态");
        let cols = fbb.create_vector(&[col1, col2]);

        let c1 = fbb.create_string("12:00");
        let c2 = fbb.create_string("正常");
        let cells = fbb.create_vector(&[c1, c2]);
        let row =
            wire::KitTableRow::create(&mut fbb, &wire::KitTableRowArgs { cells: Some(cells) });
        let rows = fbb.create_vector(&[row]);

        let stops = fbb.create_vector(&[
            wire::KitGradientStop::new(0x00ff_ffff, 1.5),
            wire::KitGradientStop::new(0x1122_33ff, -0.5),
        ]);
        let nine_patch = wire::KitNinePatch::new(12.0, 14.0, 12.0, 14.0);
        let fill = wire::KitFillStyle::create(
            &mut fbb,
            &wire::KitFillStyleArgs {
                bg_color: 0x1020_30e0,
                gradient_angle_deg: 90.0,
                gradient_stops: Some(stops),
                bg_image_key: Some(bg_key),
                bg_fit: KitImageFit::NinePatch,
                nine_patch: Some(&nine_patch),
                border_color: 0x4488_ccff,
                border_width: 2.0,
                border_radius: 8.0,
                ..Default::default()
            },
        );
        let root = wire::KitSnapshot::create(
            &mut fbb,
            &wire::KitSnapshotArgs {
                kind: KitKind::Table,
                design_width: 480.0,
                design_height: 320.0,
                fill: Some(fill),
                text: Some(text),
                table_columns: Some(cols),
                table_rows: Some(rows),
                table_show_index: true,
                page_index: 5,
                page_count: 3,
                show_pager: true,
                ..Default::default()
            },
        );
        wire::finish_kit_snapshot_buffer(&mut fbb, root);

        let kit = decode_kit(fbb.finished_data()).expect("valid DTKT snapshot");
        assert_eq!(kit.kind, KitKind::Table);
        assert_eq!(kit.text, "监控面板");
        assert_eq!(kit.fill.bg_fit, KitImageFit::NinePatch);
        assert_eq!(kit.fill.nine_patch.left, 14.0);
        assert_eq!(kit.fill.gradient_stops.len(), 2);
        assert_eq!(kit.fill.gradient_stops[0].position, 0.0);
        assert_eq!(kit.fill.gradient_stops[1].position, 1.0);
        assert_eq!(kit.table_columns, vec!["时间", "状态"]);
        assert_eq!(kit.table_rows.len(), 1);
        assert_eq!(kit.page_index, 2);
        assert_eq!(kit.page_count, 3);
    }

    #[test]
    fn rejects_invalid_or_corrupt_dtkt_buffers() {
        assert!(decode_kit(b"").is_err());
        assert!(decode_kit(b"NOT_DTKT_PAYLOAD").is_err());

        let mut fbb = FlatBufferBuilder::new();
        let root = wire::KitSnapshot::create(
            &mut fbb,
            &wire::KitSnapshotArgs {
                kind: KitKind(200),
                ..Default::default()
            },
        );
        wire::finish_kit_snapshot_buffer(&mut fbb, root);
        assert!(decode_kit(fbb.finished_data()).is_err());
    }

    #[test]
    fn decodes_main_visual_and_extended_fields_with_sanitization() {
        let mut fbb = FlatBufferBuilder::new();
        let main_img = fbb.create_string("/kits/assets/brain.webp");
        let menu_bg = fbb.create_string("/kits/assets/ring.webp");
        let menu_icon = fbb.create_string("/kits/assets/icon.webp");
        let kpi_lbl = fbb.create_string("在途订单");
        let kpi_val = fbb.create_string("53699");
        let kpi_item = wire::KitItem::create(
            &mut fbb,
            &wire::KitItemArgs {
                label: Some(kpi_lbl),
                value: Some(kpi_val),
                ..Default::default()
            },
        );
        let kpi_items = fbb.create_vector(&[kpi_item]);
        let item_lbl = fbb.create_string("服装");
        let menu_item = wire::KitItem::create(
            &mut fbb,
            &wire::KitItemArgs {
                label: Some(item_lbl),
                ..Default::default()
            },
        );
        let items = fbb.create_vector(&[menu_item]);
        let default_fill = wire::KitFillStyle::create(
            &mut fbb,
            &wire::KitFillStyleArgs {
                bg_color: 0x1122_3300,
                ..Default::default()
            },
        );
        let title_style = wire::KitTextStyle::create(
            &mut fbb,
            &wire::KitTextStyleArgs {
                size: 18.0,
                ..Default::default()
            },
        );
        let value_style = wire::KitTextStyle::create(
            &mut fbb,
            &wire::KitTextStyleArgs {
                size: 36.0,
                bold: true,
                ..Default::default()
            },
        );
        let root = wire::KitSnapshot::create(
            &mut fbb,
            &wire::KitSnapshotArgs {
                kind: KitKind::MainVisual,
                design_width: 1920.0,
                design_height: 1080.0,
                items: Some(items),
                single_line: true,
                item_default_fill: Some(default_fill),
                main_element_image_key: Some(main_img),
                main_element_width: f32::NAN,
                main_element_height: 280.0,
                main_element_offset_x: 12.0,
                main_element_offset_y: -20.0,
                kpi_items: Some(kpi_items),
                kpi_title_style: Some(title_style),
                kpi_value_style: Some(value_style),
                menu_bg_image_key: Some(menu_bg),
                menu_icon_key: Some(menu_icon),
                animation_speed: 20.0,
                animate_enabled: false,
                ..Default::default()
            },
        );
        wire::finish_kit_snapshot_buffer(&mut fbb, root);

        let kit = decode_kit(fbb.finished_data()).expect("valid MainVisual DTKT");
        assert_eq!(kit.kind, KitKind::MainVisual);
        assert!(kit.single_line);
        assert_eq!(
            kit.item_default_fill.as_ref().map(|f| f.bg_color),
            Some(0x1122_3300)
        );
        assert_eq!(kit.main_element_image_key, "/kits/assets/brain.webp");
        assert_eq!(kit.main_element_width, 260.0);
        assert_eq!(kit.main_element_height, 280.0);
        assert_eq!(kit.main_element_offset_x, 12.0);
        assert_eq!(kit.main_element_offset_y, -20.0);
        assert_eq!(kit.kpi_items.len(), 1);
        assert_eq!(kit.kpi_items[0].label, "在途订单");
        assert_eq!(kit.kpi_items[0].value, "53699");
        assert_eq!(kit.kpi_title_style.map(|s| s.size), Some(18.0));
        assert_eq!(kit.kpi_value_style.map(|s| s.bold), Some(true));
        assert_eq!(kit.menu_bg_image_key, "/kits/assets/ring.webp");
        assert_eq!(kit.menu_icon_key, "/kits/assets/icon.webp");
        assert_eq!(kit.animation_speed, 20.0);
        assert!(!kit.animate_enabled);
    }

    #[test]
    fn decodes_control_kit_fields_with_bounds_clamping() {
        let mut fbb = FlatBufferBuilder::new();
        let text = fbb.create_string("2026-11-30 10:20:30");
        let root = wire::KitSnapshot::create(
            &mut fbb,
            &wire::KitSnapshotArgs {
                kind: KitKind::Calendar,
                design_width: 320.0,
                design_height: 280.0,
                text: Some(text),
                control_min: f64::NAN,
                control_max: 1.0e18,
                control_value: -1.0e18,
                control_ratio: 2.5,
                control_flags: 0x00ff,
                control_radius: 9999.0,
                control_size: -12.0,
                control_border_width: 120.0,
                control_offset_x: 5000.0,
                control_offset_y: -5000.0,
                control_pad_top: 12.0,
                control_pad_right: 16.0,
                control_pad_bottom: 999.0,
                control_pad_left: -4.0,
                cal_year: 2026,
                cal_month: 25,
                cal_first_weekday: 12,
                cal_days_in_month: 40,
                cal_today: 0,
                ..Default::default()
            },
        );
        wire::finish_kit_snapshot_buffer(&mut fbb, root);

        let kit = decode_kit(fbb.finished_data()).expect("valid control DTKT");
        assert_eq!(kit.kind, KitKind::Calendar);
        assert_eq!(kit.control_min, 0.0);
        assert_eq!(kit.control_max, 1.0e12);
        assert_eq!(kit.control_value, -1.0e12);
        assert_eq!(kit.control_ratio, 1.0);
        assert_eq!(kit.control_flags, 0x00ff);
        assert_eq!(kit.control_radius, 512.0);
        assert_eq!(kit.control_size, 0.0);
        assert_eq!(kit.control_border_width, 64.0);
        assert_eq!(kit.control_offset_x, 2048.0);
        assert_eq!(kit.control_offset_y, -2048.0);
        assert_eq!(kit.control_pad_top, 12.0);
        assert_eq!(kit.control_pad_right, 16.0);
        assert_eq!(kit.control_pad_bottom, 512.0);
        assert_eq!(kit.control_pad_left, 0.0);
        assert_eq!(kit.cal_year, 2026);
        assert_eq!(kit.cal_month, 12);
        assert_eq!(kit.cal_first_weekday, 6);
        assert_eq!(kit.cal_days_in_month, 31);
        assert_eq!(kit.cal_today, 1);
    }

    #[test]
    fn decodes_scene3d_dtkt_with_native_pieces_and_cover_url() {
        use super::KitOptValue;

        let mut fbb = FlatBufferBuilder::new();
        let cover = fbb.create_string("/kits/assets/city-cover.png");
        let label = fbb.create_string("智慧城市 3D");
        let widget_type = fbb.create_string("widget.3d.city-builder");
        let base_url = fbb.create_string("/kits/assets/");

        let opt_day_key = fbb.create_string("daytime");
        let opt_day_val = wire::KitOptInt::create(&mut fbb, &wire::KitOptIntArgs { val: 14 });
        let opt_day = wire::KitOptionEntry::create(
            &mut fbb,
            &wire::KitOptionEntryArgs {
                key: Some(opt_day_key),
                val_type: wire::KitOptValue::KitOptInt,
                val: Some(opt_day_val.as_union_value()),
            },
        );
        let root_opts = fbb.create_vector(&[opt_day]);

        let piece_uid = fbb.create_string("p1");
        let piece_name = fbb.create_string("主场景");
        let piece_type = fbb.create_string("scene");
        let pad_key = fbb.create_string("padding");
        let pad_str = fbb.create_string(&"x".repeat(512));
        let pad_val =
            wire::KitOptStr::create(&mut fbb, &wire::KitOptStrArgs { val: Some(pad_str) });
        let pad_entry = wire::KitOptionEntry::create(
            &mut fbb,
            &wire::KitOptionEntryArgs {
                key: Some(pad_key),
                val_type: wire::KitOptValue::KitOptStr,
                val: Some(pad_val.as_union_value()),
            },
        );
        let piece_opts = fbb.create_vector(&[pad_entry]);
        let piece = wire::KitPiece3d::create(
            &mut fbb,
            &wire::KitPiece3dArgs {
                uid: Some(piece_uid),
                name: Some(piece_name),
                piece_type: Some(piece_type),
                options: Some(piece_opts),
                ..Default::default()
            },
        );
        let pieces = fbb.create_vector(&[piece]);
        let scene3d = wire::KitScene3d::create(
            &mut fbb,
            &wire::KitScene3dArgs {
                widget_type: Some(widget_type),
                base_assets_url: Some(base_url),
                options: Some(root_opts),
                pieces: Some(pieces),
            },
        );
        let fill = wire::KitFillStyle::create(
            &mut fbb,
            &wire::KitFillStyleArgs {
                bg_image_key: Some(cover),
                bg_fit: KitImageFit::Cover,
                ..Default::default()
            },
        );
        let root = wire::KitSnapshot::create(
            &mut fbb,
            &wire::KitSnapshotArgs {
                kind: KitKind::Scene3D,
                design_width: 1920.0,
                design_height: 1080.0,
                fill: Some(fill),
                text: Some(label),
                scene3d: Some(scene3d),
                ..Default::default()
            },
        );
        wire::finish_kit_snapshot_buffer(&mut fbb, root);

        let kit = decode_kit(fbb.finished_data()).expect("valid Scene3D DTKT");
        assert_eq!(kit.kind, KitKind::Scene3D);
        assert_eq!(kit.fill.bg_image_key, "/kits/assets/city-cover.png");
        assert_eq!(kit.text, "智慧城市 3D");
        let s3d = kit.scene3d.expect("decoded native KitScene3d");
        assert_eq!(s3d.widget_type, "widget.3d.city-builder");
        assert_eq!(s3d.base_assets_url.as_deref(), Some("/kits/assets/"));
        assert_eq!(s3d.options.get("daytime"), Some(&KitOptValue::Int(14)));
        assert_eq!(s3d.pieces.len(), 1);
        assert_eq!(s3d.pieces[0].piece_type, "scene");
    }

    #[test]
    fn decode_kit_rejects_unsafe_urls_while_allowing_registry_keys_and_rtsp() {
        let build_kit = |bg_key: &str, opt_key: &str, opt_val: &str| -> Vec<u8> {
            let mut fbb = FlatBufferBuilder::new();
            let bg = fbb.create_string(bg_key);
            let fill = wire::KitFillStyle::create(
                &mut fbb,
                &wire::KitFillStyleArgs {
                    bg_image_key: Some(bg),
                    ..Default::default()
                },
            );
            let ok = fbb.create_string(opt_key);
            let ov = fbb.create_string(opt_val);
            let ostr = wire::KitOptStr::create(&mut fbb, &wire::KitOptStrArgs { val: Some(ov) });
            let oentry = wire::KitOptionEntry::create(
                &mut fbb,
                &wire::KitOptionEntryArgs {
                    key: Some(ok),
                    val_type: wire::KitOptValue::KitOptStr,
                    val: Some(ostr.as_union_value()),
                },
            );
            let opts = fbb.create_vector(&[oentry]);
            let ptype = fbb.create_string("gltf");
            let piece = wire::KitPiece3d::create(
                &mut fbb,
                &wire::KitPiece3dArgs {
                    piece_type: Some(ptype),
                    options: Some(opts),
                    ..Default::default()
                },
            );
            let pieces = fbb.create_vector(&[piece]);
            let wtype = fbb.create_string("widget.3d.city-builder");
            let s3d = wire::KitScene3d::create(
                &mut fbb,
                &wire::KitScene3dArgs {
                    widget_type: Some(wtype),
                    base_assets_url: None,
                    options: None,
                    pieces: Some(pieces),
                },
            );
            let root = wire::KitSnapshot::create(
                &mut fbb,
                &wire::KitSnapshotArgs {
                    kind: KitKind::Scene3D,
                    fill: Some(fill),
                    scene3d: Some(s3d),
                    ..Default::default()
                },
            );
            wire::finish_kit_snapshot_buffer(&mut fbb, root);
            fbb.finished_data().to_vec()
        };

        assert!(decode_kit(&build_kit("panel::bg", "rtsp-address", "rtsp://")).is_ok());
        assert!(decode_kit(&build_kit("javascript:alert(1)", "model", "/ok.glb")).is_err());
        assert!(
            decode_kit(&build_kit(
                "panel::bg",
                "model",
                "data:image/png;charset=utf-8,<script>alert(1)</script>"
            ))
            .is_err()
        );
        assert!(decode_kit(&build_kit("panel::bg", "url", "../etc/passwd")).is_err());
    }
}
