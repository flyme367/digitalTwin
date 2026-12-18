use flatbuffers::VerifierOptions;

use crate::chart_generated::{
    self as wire, AxisLabelPos, AxisValueFormat, Bar3dShape, BarShape, CalendarPeriod,
    CategoryPlaybackMode, ChartExtendedStyle, ChartFont, ChartLayout, ChartRow, ChartSeries,
    ChartStyle, ChartTheme, ColorConditionOp, GaugeAxisShape, GaugePointerType, LabelPosition,
    LegendMarker, LegendPosition, LineStyle, PercentDenominatorMode, PieDecorationType, PointShape,
    RotationDirection, SymbolShape, TopShapeType, WaterShape, XAxisPosition,
};

const MAX_ROWS: usize = 10_000;
const MAX_SERIES: usize = 32;
const MAX_WIRE_SIZE: usize = 8 * 1024 * 1024;

fn number(value: f64) -> Option<f64> {
    (value.is_finite() && value.abs() < 1.0e100).then_some(value)
}

fn opt_pos_f32(value: f32) -> Option<f32> {
    (value.is_finite() && value > 0.0).then_some(value)
}

fn opt_nonneg_f32(value: f32) -> Option<f32> {
    (value.is_finite() && value >= 0.0).then_some(value)
}

fn clamp_f32(value: f32, fallback: f32, min: f32, max: f32) -> f32 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

fn opt_decimals(value: u8) -> Option<usize> {
    (value != 255).then(|| usize::from(value.min(6)))
}

#[derive(Clone, Debug)]
pub struct Chart {
    pub layout: ChartLayout,
    pub rows: Vec<Row>,
    pub series: Vec<Series>,
    pub palette: Vec<u32>,
    pub style: Style,
    pub ticks: Vec<Tick>,
}

impl Chart {
    /// Reports whether a category-only pizza needs a fresh random layout.
    #[must_use]
    pub fn pizza_rebuild_changed(&self, next: &Self) -> bool {
        if self.layout != ChartLayout::Pizza || next.layout != ChartLayout::Pizza {
            return true;
        }
        let a = &self.style;
        let b = &next.style;
        self.rows != next.rows
            || self.series != next.series
            || self.palette != next.palette
            || a.foreground != b.foreground
            || a.background != b.background
            || a.theme != b.theme
            || a.labels != b.labels
            || a.tooltip != b.tooltip
            || a.tooltip_foreground != b.tooltip_foreground
            || a.tooltip_background != b.tooltip_background
            || a.tooltip_field_names != b.tooltip_field_names
            || a.tooltip_field_name_color != b.tooltip_field_name_color
            || a.tooltip_field_name_size != b.tooltip_field_name_size
            || a.tooltip_field_value_size != b.tooltip_field_value_size
            || a.tooltip_box_padding != b.tooltip_box_padding
            || a.tooltip_box_radius != b.tooltip_box_radius
            || a.category_options != b.category_options
            || a.marker != b.marker
            || a.precision != b.precision
            || a.unit != b.unit
            || a.ref_width != b.ref_width
            || a.ref_height != b.ref_height
            || a.padding != b.padding
            || a.radar_levels != b.radar_levels
            || a.pizza_slice_mode != b.pizza_slice_mode
            || a.pizza_axis_label != b.pizza_axis_label
            || a.pizza_axis_color != b.pizza_axis_color
            || a.pizza_axis_width != b.pizza_axis_width
            || a.pizza_label_color != b.pizza_label_color
            || a.pizza_label_size != b.pizza_label_size
            || a.pizza_label_offset != b.pizza_label_offset
            || a.pizza_label_font != b.pizza_label_font
            || a.pizza_label_bold != b.pizza_label_bold
            || a.pizza_label_italic != b.pizza_label_italic
    }

    pub fn is_animated(&self) -> bool {
        (self.style.animate
            && (self.style.category_options.is_some()
                && !matches!(
                    self.layout,
                    ChartLayout::Radar
                        | ChartLayout::Pizza
                        | ChartLayout::Funnel
                        | ChartLayout::CompareFunnel
                        | ChartLayout::SymmetricFunnel
                        | ChartLayout::Waffle
                        | ChartLayout::Treemap
                        | ChartLayout::RadialHeat
                        | ChartLayout::ColorBlocks
                )
                || matches!(
                    self.layout,
                    ChartLayout::Columns
                        | ChartLayout::StackedColumns
                        | ChartLayout::PercentColumns
                        | ChartLayout::RangeColumns
                        | ChartLayout::Waterfall
                        | ChartLayout::Histogram
                        | ChartLayout::Bars
                        | ChartLayout::StackedBars
                        | ChartLayout::PercentBars
                        | ChartLayout::RangeBars
                        | ChartLayout::DualColumns
                        | ChartLayout::DualStacked
                        | ChartLayout::Pictorial
                        | ChartLayout::Sankey
                        | ChartLayout::Sunburst
                        | ChartLayout::PathAnimation
                        | ChartLayout::RacingBars
                        | ChartLayout::Waterball
                        | ChartLayout::Rain
                        | ChartLayout::BarBubbles
                        | ChartLayout::HorizontalBubbles
                        | ChartLayout::Columns3d
                        | ChartLayout::StackedColumns3d
                )))
            || (matches!(
                self.layout,
                ChartLayout::BarBubbles | ChartLayout::HorizontalBubbles
            ) && self.style.bar_bubble_animation)
            || self.style.row_carousel
            || self.style.flow_enabled
            || self.style.bar_texture_animation
            || self.style.graph_auto_rotation
            || (self.style.pie_decoration_show && self.style.pie_decoration_speed > 0.0)
    }

    /// Reports whether a Sankey replacement changes its visible graph and should replay its entrance.
    #[must_use]
    pub fn sankey_entrance_changed(&self, next: &Self) -> bool {
        if self.layout != ChartLayout::Sankey
            || next.layout != ChartLayout::Sankey
            || !next.style.animate
        {
            return false;
        }
        let a = &self.style;
        let b = &next.style;
        !a.animate
            || self.palette != next.palette
            || a.sankey_node_width != b.sankey_node_width
            || a.sankey_node_gap != b.sankey_node_gap
            || a.sankey_link_opacity != b.sankey_link_opacity
            || a.sankey_gradient != b.sankey_gradient
            || a.padding != b.padding
            || a.labels != b.labels
            || a.label_font_size != b.label_font_size
            || a.label_color != b.label_color
            || a.foreground != b.foreground
            || a.background != b.background
            || a.theme != b.theme
            || a.ref_width != b.ref_width
            || a.ref_height != b.ref_height
            || self.rows.len() != next.rows.len()
            || self.rows.iter().zip(&next.rows).any(|(left, right)| {
                left.from != right.from
                    || left.to != right.to
                    || left.positive_total().to_bits() != right.positive_total().to_bits()
            })
    }

    /// Reports whether a river graph update should replay its entrance.
    #[must_use]
    pub fn river_entrance_changed(&self, next: &Self) -> bool {
        if self.layout != ChartLayout::Stream || next.layout != ChartLayout::Stream {
            return false;
        }
        let a = &self.style;
        let b = &next.style;
        self.rows != next.rows
            || self.series != next.series
            || self.palette != next.palette
            || a.river_top != b.river_top
            || a.river_bottom != b.river_bottom
            || a.river_top_down != b.river_top_down
            || a.river_border != b.river_border
            || a.river_border_color != b.river_border_color
            || a.smooth != b.smooth
            || a.opacity != b.opacity
            || a.padding != b.padding
            || a.ref_width != b.ref_width
            || a.ref_height != b.ref_height
            || a.visible_categories != b.visible_categories
            || a.animate != b.animate
            || a.category_options != b.category_options
            || a.legend != b.legend
            || a.legend_position != b.legend_position
            || a.foreground != b.foreground
            || a.background != b.background
            || a.theme != b.theme
            || a.show_x != b.show_x
            || a.show_x_label != b.show_x_label
            || a.show_x_line != b.show_x_line
            || a.grid_x != b.grid_x
            || a.x_label_color != b.x_label_color
            || a.x_label_size != b.x_label_size
            || a.x_line_color != b.x_line_color
            || a.x_line_width != b.x_line_width
    }

    pub(crate) fn dual_axis(&self) -> Option<&CategoryStyle> {
        match self.layout {
            ChartLayout::DualColumns | ChartLayout::DualStacked => {
                self.style.category_options.as_ref()
            }
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CategoryStyle {
    pub playback: CategoryPlaybackMode,
    pub delay: f64,
    pub row_hold: f64,
    pub scroll_duration: f64,
    pub scroll_hold: f64,
    pub looping: bool,
    pub loop_interval: f64,
    pub axis_trigger: bool,
    pub shadow_color: u32,
    pub vertical_pointer: bool,
    pub horizontal_pointer: bool,
    pub pointer_color: u32,
    pub pointer_style: LineStyle,
    pub pointer_width: f32,
    pub tooltip_title: bool,
    pub tooltip_title_color: u32,
    pub tooltip_title_size: f32,
    pub tooltip_background_image_key: String,
    pub tooltip_icon: bool,
    pub tooltip_name_color: u32,
    pub tooltip_font_size: f32,
    pub tooltip_padding: [f32; 2],
    pub tooltip_radius: f32,
    pub tooltip_formats: [AxisValueFormat; 2],
    pub tooltip_right_decimals: usize,
    pub tooltip_decimals: Option<usize>,
    pub tooltip_pad_zeros: bool,
    pub tooltip_comma: bool,
}

impl CategoryStyle {
    /// Tooltip settings for radar snapshots created before category options were encoded.
    pub(crate) fn radar_tooltip(style: &Style) -> Self {
        Self {
            playback: CategoryPlaybackMode::CarouselCurrent,
            delay: 1.0,
            row_hold: 2.0,
            scroll_duration: 0.5,
            scroll_hold: 2.0,
            looping: false,
            loop_interval: 0.0,
            axis_trigger: true,
            shadow_color: 0,
            vertical_pointer: false,
            horizontal_pointer: false,
            pointer_color: 0x9999_99ff,
            pointer_style: LineStyle::Dashed,
            pointer_width: 1.0,
            tooltip_title: false,
            tooltip_title_color: 0xffff_ffff,
            tooltip_title_size: 16.0,
            tooltip_background_image_key: String::new(),
            tooltip_icon: true,
            tooltip_name_color: style.tooltip_field_name_color,
            tooltip_font_size: style.tooltip_field_value_size,
            tooltip_padding: style.tooltip_box_padding,
            tooltip_radius: style.tooltip_box_radius,
            tooltip_formats: [AxisValueFormat::Normal; 2],
            tooltip_right_decimals: style.precision,
            tooltip_decimals: Some(style.precision),
            tooltip_pad_zeros: false,
            tooltip_comma: false,
        }
    }

    pub(crate) fn from_wire(options: wire::CategoryOptions<'_>) -> Self {
        let seconds = |value, fallback, min, max| f64::from(clamp_f32(value, fallback, min, max));
        let playback = options.playback();
        let pointer_style = options.pointer_style();
        Self {
            playback: if playback.variant_name().is_some() {
                playback
            } else {
                CategoryPlaybackMode::CarouselCurrent
            },
            delay: seconds(options.delay(), 1.0, 0.0, 60.0),
            row_hold: seconds(options.row_hold(), 2.0, 0.1, 120.0),
            scroll_duration: seconds(options.scroll_duration(), 0.5, 0.1, 60.0),
            scroll_hold: seconds(options.scroll_hold(), 2.0, 0.0, 120.0),
            looping: options.loop_(),
            loop_interval: seconds(options.loop_interval(), 0.0, 0.0, 3_600.0),
            axis_trigger: options.axis_trigger(),
            shadow_color: options.shadow_color(),
            vertical_pointer: options.vertical_pointer(),
            horizontal_pointer: options.horizontal_pointer(),
            pointer_color: options.pointer_color(),
            pointer_style: if pointer_style.variant_name().is_some() {
                pointer_style
            } else {
                LineStyle::Dashed
            },
            pointer_width: clamp_f32(options.pointer_width(), 1.0, 0.0, 20.0),
            tooltip_title: options.tooltip_title(),
            tooltip_title_color: options.tooltip_title_color(),
            tooltip_title_size: clamp_f32(options.tooltip_title_size(), 16.0, 6.0, 72.0),
            tooltip_background_image_key: options
                .tooltip_background_image_key()
                .unwrap_or_default()
                .to_owned(),
            tooltip_icon: options.tooltip_icon(),
            tooltip_name_color: options.tooltip_name_color(),
            tooltip_font_size: clamp_f32(options.tooltip_font_size(), 14.0, 6.0, 48.0),
            tooltip_padding: [
                clamp_f32(options.tooltip_padding_x(), 10.0, 0.0, 100.0),
                clamp_f32(options.tooltip_padding_y(), 5.0, 0.0, 100.0),
            ],
            tooltip_radius: clamp_f32(options.tooltip_radius(), 5.0, 0.0, 50.0),
            tooltip_formats: [
                options.tooltip_left_format(),
                options.tooltip_right_format(),
            ],
            tooltip_right_decimals: usize::from(options.tooltip_right_decimals().min(6)),
            tooltip_decimals: opt_decimals(options.tooltip_decimals()),
            tooltip_pad_zeros: options.tooltip_pad_zeros(),
            tooltip_comma: options.tooltip_comma(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Row {
    pub label: String,
    pub column: String,
    pub values: Vec<Option<f64>>,
    pub from: String,
    pub to: String,
    pub period: String,
    pub x: Option<f64>,
    pub start: Option<f64>,
    pub end: Option<f64>,
    pub color: u32,
    pub children: Vec<Row>,
    pub is_total: bool,
    pub waterfall_start: Option<f64>,
    pub waterfall_end: Option<f64>,
    pub plan_color: u32,
    pub gradient_end: u32,
    pub border_color: u32,
    pub image_key: String,
    pub source_indices: Vec<Option<usize>>,
    pub render_label: Option<String>,
}

impl Row {
    pub fn value(&self, index: usize) -> Option<f64> {
        self.values
            .get(index)
            .copied()
            .flatten()
            .filter(|v| v.is_finite())
    }

    pub fn positive_total(&self) -> f64 {
        self.value(0)
            .unwrap_or_else(|| self.children.iter().map(Self::positive_total).sum())
            .max(0.0)
    }

    fn from_wire(row: ChartRow<'_>) -> Self {
        let label = |value: Option<&str>| value.unwrap_or_default().to_owned();
        Self {
            label: label(row.label()),
            column: label(row.column()),
            from: label(row.from()),
            to: label(row.to()),
            period: label(row.period()),
            values: row
                .values()
                .into_iter()
                .flatten()
                .take(MAX_SERIES)
                .map(number)
                .collect(),
            x: number(row.x()),
            start: number(row.start()),
            end: number(row.end()),
            color: row.color(),
            children: row
                .children()
                .into_iter()
                .flatten()
                .map(Self::from_wire)
                .collect(),
            is_total: row.is_total(),
            waterfall_start: number(row.waterfall_start()),
            waterfall_end: number(row.waterfall_end()),
            plan_color: row.plan_color(),
            gradient_end: row.gradient_end(),
            border_color: row.border_color(),
            image_key: label(row.image_key()),
            source_indices: row
                .source_indices()
                .into_iter()
                .flatten()
                .take(MAX_SERIES)
                .map(|index| usize::try_from(index).ok())
                .collect(),
            render_label: row.render_label().map(str::to_owned),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Series {
    pub label: String,
    pub color: u32,
    pub line_style: LineStyle,
    pub gradient_start: u32,
    pub gradient_mid: u32,
    pub gradient_end: u32,
    pub gradient_mid_pos: f32,
    pub gradient_angle: Option<f32>,
    pub area_top_color: u32,
    pub area_bottom_color: u32,
    pub side_color: u32,
    pub top_color: u32,
    pub border_color: u32,
    pub bar_emphasis_color: u32,
    pub(crate) bar3d_front_color: u32,
    pub(crate) bar3d_highlight: Option<Bar3dHighlight>,
    pub smooth_override: Option<bool>,
    pub point_shape_override: Option<PointShape>,
    pub point_radius_override: Option<f32>,
    pub line_width_override: Option<f32>,
}

impl Series {
    fn from_wire(series: ChartSeries<'_>) -> Self {
        let smooth_override = match series.smooth_override() {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        };
        let point_shape_override = (series.point_shape_override() != 255)
            .then(|| PointShape(series.point_shape_override()))
            .filter(|shape| shape.variant_name().is_some());
        let point_radius_override = opt_nonneg_f32(series.point_size_override())
            .map(|diameter| (diameter * 0.5).clamp(0.0, 32.0));
        let line_width_override =
            opt_nonneg_f32(series.line_width_override()).map(|width| width.clamp(0.0, 24.0));
        Self {
            label: series.label().unwrap_or_default().to_owned(),
            color: series.color(),
            line_style: if series.line_style().variant_name().is_some() {
                series.line_style()
            } else {
                LineStyle::Solid
            },
            gradient_start: series.gradient_start(),
            gradient_mid: series.gradient_mid(),
            gradient_end: series.gradient_end(),
            gradient_mid_pos: clamp_f32(series.gradient_mid_pos(), 0.5, 0.0, 1.0),
            gradient_angle: series
                .gradient_angle()
                .is_finite()
                .then_some(series.gradient_angle()),
            area_top_color: series.area_top_color(),
            area_bottom_color: series.area_bottom_color(),
            side_color: series.side_color(),
            top_color: series.top_color(),
            border_color: series.border_color(),
            bar_emphasis_color: series.bar_emphasis_color(),
            bar3d_front_color: series.bar3d_front_color(),
            bar3d_highlight: series.bar3d_highlight().map(|style| Bar3dHighlight {
                colors: [style.front(), style.side(), style.top(), style.border()],
                border_width: style
                    .border_width()
                    .is_finite()
                    .then(|| style.border_width().clamp(0.0, 20.0)),
            }),
            smooth_override,
            point_shape_override,
            point_radius_override,
            line_width_override,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Bar3dHighlight {
    pub colors: [u32; 4],
    pub border_width: Option<f32>,
}

#[derive(Clone, Debug)]
pub(crate) struct Bar3dStyle {
    pub base_zero: bool,
    pub follow_palette: bool,
    pub background: [u32; 3],
    pub border_width: f32,
    pub highlight_enabled: bool,
    pub unselected_opacity: f32,
    pub radius: f32,
    pub shape_mode: u8,
    pub zero_removal: bool,
}

impl Default for Bar3dStyle {
    fn default() -> Self {
        Self {
            base_zero: true,
            follow_palette: false,
            background: [0; 3],
            border_width: 0.0,
            highlight_enabled: false,
            unselected_opacity: 0.3,
            radius: 0.0,
            shape_mode: 0,
            zero_removal: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GaugeSection {
    pub color: u32,
    pub stop: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ColorCondition {
    pub series: i32,
    pub op: ColorConditionOp,
    pub value: f64,
    pub max_value: f64,
    pub color: u32,
    pub border_color: u32,
    pub matched_rows: Vec<usize>,
}

#[derive(Clone, Debug)]
pub struct Tick {
    pub position: f64,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct Style {
    pub foreground: u32,
    pub background: u32,
    pub grid: u32,
    pub show_x: bool,
    pub show_y: bool,
    pub grid_x: bool,
    pub grid_y: bool,
    pub legend: bool,
    pub labels: bool,
    pub tooltip: bool,
    pub tooltip_foreground: u32,
    pub tooltip_background: u32,
    pub tooltip_field_names: [String; 4],
    pub tooltip_field_name_color: u32,
    pub tooltip_field_name_size: f32,
    pub tooltip_field_value_size: f32,
    pub tooltip_box_padding: [f32; 2],
    pub tooltip_box_radius: f32,
    pub smooth: bool,
    pub points: bool,
    pub gradient: bool,
    pub inverted: bool,
    pub right_axis: bool,
    pub reverse_dual: bool,
    pub(crate) category_options: Option<CategoryStyle>,
    pub animate: bool,
    pub font: f32,
    pub stroke: f32,
    pub marker: f32,
    pub bubble_time_calendar: bool,
    pub bar_width: f32,
    pub corner: f32,
    pub opacity: f32,
    pub inner_radius: f32,
    pub minimum: Option<f64>,
    pub maximum: Option<f64>,
    pub right_minimum: Option<f64>,
    pub right_maximum: Option<f64>,
    pub duration: f64,
    pub precision: usize,
    pub unit: String,

    // Reference size, padding, category slicing, and palette cycling.
    pub ref_width: f32,
    pub ref_height: f32,
    pub padding: [Option<f32>; 4],
    pub horizontal_contain_labels: bool,
    pub horizontal_nearest_ticks: bool,
    pub visible_categories: Option<usize>,
    pub palette_cycle: bool,

    // Legend configuration.
    pub legend_position: LegendPosition,
    pub legend_marker: LegendMarker,
    pub legend_font_size: f32,
    pub legend_color: u32,
    pub legend_marker_size: f32,
    pub legend_gap: f32,
    pub legend_paginated: bool,
    pub legend_page_icon_size: f32,
    pub legend_page_icon_color: u32,
    pub legend_page_inactive_color: u32,
    pub legend_page_text_size: f32,
    pub legend_page_text_color: u32,
    pub legend_page_item_gap: f32,
    pub legend_page_gap: f32,
    pub legend_shadow_color: u32,
    pub legend_shadow_blur: f32,
    pub legend_shadow_offset_x: f32,
    pub legend_shadow_offset_y: f32,
    pub label_shadow_color: u32,
    pub label_shadow_blur: f32,
    pub label_shadow_offset_x: f32,
    pub label_shadow_offset_y: f32,
    pub x_label_shadow_color: u32,
    pub x_label_shadow_blur: f32,
    pub x_label_shadow_offset_x: f32,
    pub x_label_shadow_offset_y: f32,
    pub y_label_shadow_color: u32,
    pub y_label_shadow_blur: f32,
    pub y_label_shadow_offset_x: f32,
    pub y_label_shadow_offset_y: f32,
    pub legend_page_left_image_key: String,
    pub legend_page_right_image_key: String,
    pub legend_max_chars: usize,
    pub label_tilt: f32,
    pub line_label_tilt: f32,
    pub right_label_shadow_color: u32,
    pub right_label_shadow_blur: f32,
    pub right_label_shadow_offset_x: f32,
    pub right_label_shadow_offset_y: f32,
    pub tooltip_shadow_color: u32,
    pub tooltip_background_blur: f32,
    pub tooltip_pointer_shadow_offset_x: f32,
    pub tooltip_pointer_shadow_offset_y: f32,

    // Independent X, Y, RightY axes and grids.
    pub show_x_line: bool,
    pub x_line_color: u32,
    pub x_line_width: f32,
    pub x_line_style: LineStyle,
    pub show_x_ticks: bool,
    pub x_tick_color: u32,
    pub x_tick_width: f32,
    pub x_tick_length: f32,
    pub show_x_label: bool,
    pub x_label_color: u32,
    pub x_label_size: f32,
    pub x_label_offset: f32,
    pub x_label_rotate: f32,
    pub x_position: XAxisPosition,

    pub show_y_line: bool,
    pub y_line_color: u32,
    pub y_line_width: f32,
    pub y_line_style: LineStyle,
    pub show_y_ticks: bool,
    pub y_tick_color: u32,
    pub y_tick_width: f32,
    pub y_tick_length: f32,
    pub show_y_label: bool,
    pub y_label_color: u32,
    pub y_label_size: f32,
    pub y_label_offset: f32,
    pub y_label_pos: AxisLabelPos,
    pub axis_round_y: bool,
    pub axis_interval_y: Option<f64>,
    pub format_y: AxisValueFormat,
    pub y_decimals: Option<usize>,

    pub show_right_line: bool,
    pub right_line_color: u32,
    pub right_line_width: f32,
    pub show_right_ticks: bool,
    pub right_tick_color: u32,
    pub right_tick_width: f32,
    pub right_tick_length: f32,
    pub show_right_label: bool,
    pub right_label_color: u32,
    pub right_label_size: f32,
    pub right_label_offset: f32,
    pub right_inverse: bool,
    pub format_right: AxisValueFormat,
    pub right_decimals: Option<usize>,
    pub right_interval: Option<f64>,
    pub right_axis_start: Option<usize>,

    pub grid_style_x: LineStyle,
    pub grid_style_y: LineStyle,
    pub grid_dash_x: f32,
    pub grid_dash_y: f32,
    pub grid_color_x: u32,
    pub grid_color_y: u32,
    pub grid_width_x: f32,
    pub grid_width_y: f32,
    pub grid_boundary_x: bool,
    pub show_right_grid: bool,
    pub right_grid_style: LineStyle,
    pub right_grid_color: u32,

    // Bars / columns / 3D / bubble / pictorial.
    pub bar_width_px: Option<f32>,
    pub bar_group_gap: f32,
    pub bar_stack_gap: f32,
    pub bar_bg_color: u32,
    pub bar_bg_from_zero: bool,
    pub bar_bg_border_color: u32,
    pub bar_bg_border_width: f32,
    pub bar_bg_radius: f32,
    pub bar_border_color: u32,
    pub bar_border_width: f32,
    pub bar_top_shape: bool,
    pub bar_top_height: f32,
    pub bar_top_width: f32,
    pub bar_top_bottom_width: f32,
    pub bar_top_distance: f32,
    pub bar_top_color: u32,
    pub bar_top_follow_color: bool,
    pub bar_top_at_bottom: bool,
    pub bar_divider: bool,
    pub bar_divider_color: u32,
    pub bar_divider_width: f32,
    pub bar_divider_at_bottom: bool,
    pub bar_segments: usize,
    pub bar_texture_key: String,
    pub bar_bubble_preset: String,
    pub bar_bubble_animation: bool,
    pub bar_bubble_period: f64,
    pub bar_panel_title: String,
    pub waterfall_total_color: u32,
    pub symbol_shape: SymbolShape,
    pub symbol_count: usize,
    pub symbol_gap: f32,
    pub dynamic_top_dot: bool,
    pub bar3d_shape: Bar3dShape,
    pub bar3d_spacing: f32,
    pub bar3d_gap: f32,
    pub(crate) bar3d: Bar3dStyle,
    pub rain_bar_gap: f32,
    pub rain_bars_mode: bool,

    // Lines / area / points / scatter / bubble / path / stream / dataZoom.
    pub line_style: LineStyle,
    pub line_shadow_color: u32,
    pub line_shadow_blur: f32,
    pub point_shape: PointShape,
    pub point_stroke_width: f32,
    pub point_stroke_color: u32,
    pub point_glow_color: u32,
    pub point_glow_blur: f32,
    pub interval_color: u32,
    pub interval_show_caps: bool,
    pub range_area_center_value: bool,
    pub boundary_gap: bool,
    pub show_stem_lines: bool,
    pub stem_line_color: u32,
    pub bubble_min: f32,
    pub bubble_max: f32,
    pub show_data_zoom: bool,
    pub zoom_height: f32,
    pub zoom_bottom: f32,
    pub zoom_start: f32,
    pub zoom_end: f32,
    pub zoom_handle_size: f32,
    pub zoom_handle_color: u32,
    pub zoom_background: u32,
    pub zoom_foreground: u32,
    pub zoom_border_color: u32,
    pub zoom_slider_height: f32,
    pub zoom_slider_color: u32,
    pub zoom_data_line_color: u32,
    pub zoom_data_line_width: f32,
    pub zoom_data_area_color: u32,
    pub zoom_selected_area_color: u32,
    pub zoom_selected_line_color: u32,
    pub path_closed: bool,
    pub path_svg_viewbox: bool,
    pub path_marker_square: bool,
    pub path_trail_length: f32,
    pub path_marker_color: u32,
    pub river_top: f32,
    pub river_bottom: f32,
    pub river_border: f32,
    pub river_border_color: u32,

    // Data labels & dual-axis line labels.
    pub label_position: LabelPosition,
    pub label_font_size: f32,
    pub(crate) label_font: wire::ChartFont,
    pub label_color: u32,
    pub label_color_mode: bool,
    pub pie_label_name_follow_color: bool,
    pub pie_label_value_color: u32,
    pub pie3d_label_name_size: f32,
    pub pie3d_label_name_color: u32,
    pub(crate) pie3d_label_name_font: wire::ChartFont,
    pub pie_inner_radius_px: f32,
    pub grouped_column_layout: bool,
    pub label_spacing: f32,
    pub label_offset_x: f32,
    pub label_offset_y: f32,
    pub label_pad_zeros: bool,
    pub label_show_name: bool,
    pub label_show_value: bool,
    pub label_multiline: bool,
    pub label_unit_color: u32,
    pub hide_zero_labels: bool,
    pub show_line_labels: bool,
    pub line_label_position: LabelPosition,
    pub line_label_size: f32,
    pub line_label_color: u32,
    pub line_label_decimals: Option<usize>,

    // Circular / pie / 3D pie / radar / progress / gauge / waterball / funnel / heat / special.
    pub start_angle: Option<f32>,
    pub end_angle: Option<f32>,
    pub segment_gap: f32,
    pub pie_size: f32,
    pub pie_border_width: f32,
    pub pie_border_colors: Vec<u32>,
    pub pie_show_center_sum: bool,
    pub pie_center_sum_label: String,
    pub pie_highlight_width: f32,
    pub pie_3d_depth: f32,
    pub pie_3d_uplift_angle: f32,
    pub pie_3d_uplift_height: f32,
    pub pie_3d_label_line_1: f32,
    pub pie_3d_label_line_2: f32,
    pub pie_3d_center_dist: f32,
    pub pie_3d_label_line_width: f32,
    pub pie_3d_label_line_colors: Vec<u32>,

    pub radar_circle: bool,
    pub radar_levels: usize,
    pub radar_ccw: bool,
    pub radar_start_angle: f32,
    pub radar_outer_radius: f32,
    pub radar_grid_style: LineStyle,
    pub radar_grid_color: u32,
    pub radar_area_colors: Vec<u32>,
    pub radar_symbol: PointShape,
    pub radar_symbol_size: f32,
    pub pizza_axis_label: bool,
    pub pizza_axis_color: u32,

    pub progress_ring: bool,
    pub progress_ring_width: f32,
    pub progress_bg: u32,
    pub progress_vertical: bool,
    pub progress_fill_mode: u8,
    pub progress_burst_count: usize,
    pub progress_burst_gap: f32,
    pub progress_burst_background: bool,
    pub progress_corner: f32,
    pub progress_end_image_key: String,
    pub progress_end_image_width: f32,
    pub progress_end_image_height: f32,
    pub progress_label_position: u8,
    pub progress_label_number: bool,

    pub gauge_size: f32,
    pub gauge_width: f32,
    pub gauge_ticks: bool,
    pub gauge_tick_color: u32,
    pub gauge_tick_width: f32,
    pub gauge_tick_length: f32,
    pub gauge_scale_step: f32,
    pub gauge_show_scale: bool,
    pub gauge_scale_font_size: f32,
    pub gauge_scale_font_color: u32,
    pub gauge_scale_offset: f32,
    pub gauge_show_pointer: bool,
    pub gauge_pointer_length: f32,
    pub gauge_pointer_width: f32,
    pub gauge_pointer_color: u32,
    pub gauge_summary: String,
    pub gauge_show_name: bool,
    pub gauge_name_color: u32,
    pub gauge_name_size: f32,
    pub gauge_show_value: bool,
    pub gauge_value_font_size: f32,
    pub gauge_value_color: u32,

    pub water_value: Option<f64>,
    pub water_outline_color: u32,
    pub water_outline_width: f32,
    pub water_outline_distance: f32,
    pub water_gradient_top: u32,
    pub water_gradient_bottom: u32,
    pub water_label_inside_color: u32,
    pub water_label_color: u32,
    pub water_label_font_size: f32,
    pub water_shape: WaterShape,
    pub water_label_number: bool,
    pub water_background_color: u32,
    pub water_border_color: u32,
    pub water_border_width: f32,

    pub funnel_pyramid: bool,
    pub funnel_gap: f32,
    pub funnel_border_width: f32,
    pub funnel_border_color: u32,
    pub funnel_border_radius: f32,
    pub funnel_margin: f32,

    pub heatmap_smooth: bool,
    pub heatmap_cols: usize,
    pub heatmap_rows: usize,
    pub cell_gap: f32,
    pub cell_border_color: u32,
    pub cell_border_width: f32,
    pub polar_inner_radius: f32,
    pub polar_outer_radius: f32,
    pub polar_show_angle_axis: bool,
    pub polar_show_radius_axis: bool,

    pub waffle_column_major: bool,
    pub waffle_auto_grid: bool,
    pub waffle_corner_radius: f32,
    pub waffle_size: f32,
    pub waffle_item_gap: f32,

    pub treemap_spacing: f32,
    pub treemap_border_radius: f32,
    pub treemap_border_width: f32,

    pub sankey_node_width: f32,
    pub sankey_node_gap: f32,
    pub sankey_link_opacity: f32,
    pub sankey_gradient: bool,

    pub jade_inner_to_outer: bool,
    pub jade_show_track: bool,
    pub jade_max_value: Option<f64>,
    pub jade_column_width: f32,
    pub jade_inner_radius: f32,
    pub jade_outer_radius: f32,

    pub bullet_range_colors: Vec<u32>,
    pub bullet_actual_color: u32,
    pub bullet_target_color: u32,
    pub bullet_actual_width: f32,
    pub bullet_target_width: f32,
    pub bullet_target_stroke: f32,
    pub bullet_range_labels: Vec<String>,
    pub bullet_show_range_labels: bool,

    pub gantt_x_top: bool,
    pub gantt_visible_rows: Option<usize>,
    pub sunburst_radial_labels: bool,
    pub box_width: Option<f32>,
    pub box_border: f32,
    pub path_fit_square: bool,
    pub path_loop: bool,
    pub path_show_marker: bool,
    pub path_trail: bool,
    pub path_trail_width: f32,
    pub path_category_x: bool,
    pub pizza_slice_mode: bool,
    pub pizza_axis_width: f32,
    pub pizza_label_color: u32,
    pub pizza_label_size: f32,
    pub pizza_label_offset: f32,
    pub(crate) pizza_label_font: wire::ChartFont,
    pub pizza_label_bold: bool,
    pub pizza_label_italic: bool,
    pub sunburst_depth: usize,
    pub sunburst_tangent_labels: bool,
    pub sunburst_min_label_angle: f32,
    pub path_nice_axes: bool,
    pub path_label_name: bool,
    pub path_animation_delay: f64,
    pub river_top_down: bool,
    pub stream_gradient_demo: bool,
    pub reference_values: Vec<f64>,
    pub reference_colors: Vec<u32>,
    pub reference_styles: Vec<u8>,
    pub highlight_series_colors: Vec<u32>,
    pub highlight_border_colors: Vec<u32>,
    pub highlight_border_widths: Vec<f32>,
    pub highlight_text_colors: Vec<u32>,
    pub highlight_text_sizes: Vec<f32>,
    pub stream_tooltip_axis_trigger: bool,
    pub stream_tooltip_show_title: bool,
    pub funnel_rectangle: bool,
    pub funnel_reverse: bool,
    pub calendar_axes: bool,
    pub calendar_start: String,
    pub calendar_end: String,
    pub calendar_show_year: bool,
    pub calendar_separator_color: u32,
    pub calendar_separator_width: f32,
    pub heat_legend_length: f32,
    pub heat_legend_horizontal: bool,
    pub polar_angle_offset: f32,
    pub polar_radius_offset: f32,
    pub gauge_pointer_radius: f32,
    pub gauge_pointer_cap_color: u32,
    pub gauge_pointer_cap: bool,
    pub water_amplitude: f32,
    pub water_wavelength: f32,
    pub water_moves_left: bool,
    pub pie_3d_tilt: f32,
    pub pie_3d_inner_multiple: f32,
    pub gauge_fill_by_value: bool,
    pub gauge_name_above: bool,
    pub gauge_name_offset: f32,
    pub gauge_value_offset: Option<f32>,
    pub gauge_value_bold: bool,
    pub gauge_scale_decimals: usize,
    pub gauge_scale_percent: bool,
    pub racing_play_revision: u32,
    pub racing_delay: f64,
    pub racing_show_period: bool,
    pub bubble_size_data: bool,
    pub bubble_scale: f32,
    pub gantt_height: f32,
    pub gantt_custom_height: bool,
    pub gantt_tick_offset: f64,
    pub gantt_calendar_period: CalendarPeriod,
    pub gantt_visible_periods: usize,
    pub gantt_window_roll: bool,
    pub gantt_scroll_x: bool,
    pub gantt_scroll_y: bool,
    pub bullet_axis_divisions: Option<f32>,
    pub bullet_band_height: f32,
    pub bullet_calibration_space: f32,
    pub bullet_category_color: u32,
    pub bullet_category_size: f32,

    pub theme: ChartTheme,
    pub flow_enabled: bool,
    pub flow_color: u32,
    pub flow_speed: f32,
    pub tooltip_pointer_label: bool,
    pub tooltip_pointer_label_color: u32,
    pub tooltip_pointer_label_size: f32,
    pub tooltip_pointer_label_bg: u32,
    pub tooltip_pointer_shadow_color: u32,
    pub tooltip_pointer_shadow_blur: f32,
    pub zoom_text_color: u32,
    pub reference_line_names: Vec<String>,
    pub reference_line_widths: Vec<f32>,
    pub highlight_unit_colors: Vec<u32>,
    pub highlight_unit_sizes: Vec<f32>,
    pub bar_top_shape_type: TopShapeType,
    pub bar_top_shape_image_key: String,
    pub bar_top_shape_highlight_image_key: String,
    pub bar_top_shape_image_width: f32,
    pub bar_top_shape_image_height: f32,
    pub bar_top_shape_image_opacity: f32,
    pub dynamic_bar_top_image_enabled: bool,
    pub dynamic_bar_top_image_key: String,
    pub dynamic_bar_top_image_width: f32,
    pub dynamic_bar_top_image_height: f32,
    pub dynamic_bar_top_image_offset_x: f32,
    pub dynamic_bar_top_image_offset_y: f32,
    pub bar_texture_animation: bool,
    pub pie_ring_ratio: f32,
    pub pie_ring_round: bool,
    pub pie_ring_bg_size: f32,
    pub pie_ring_bg_color: u32,
    pub pie_decoration_show: bool,
    pub pie_decoration_type: PieDecorationType,
    pub pie_decoration_image_key: String,
    pub pie_decoration_text: String,
    pub pie_decoration_width: f32,
    pub pie_decoration_height: f32,
    pub pie_decoration_inner_radius: f32,
    pub pie_decoration_outer_radius: f32,
    pub pie_decoration_opacity: f32,
    pub pie_decoration_direction: RotationDirection,
    pub pie_decoration_speed: f32,
    pub pie_highlight_color: u32,
    pub pie_highlight_follow_color: bool,
    pub pie_glow_color: u32,
    pub pie_glow_blur: f32,
    pub pie_label_inside_name: bool,
    pub pie_label_inside_value: bool,
    pub pie_label_inside_size: f32,
    pub pie_label_inside_color: u32,
    pub pie3d_background_color: u32,
    pub pie3d_label_line_color: u32,
    pub pie3d_label_name_max_len: usize,
    pub pie3d_label_auto_align: bool,
    pub pie3d_label_auto_line: bool,
    pub pie3d_label_auto_vertical_distance: f32,
    pub pie3d_label_auto_horizontal_distance: f32,
    pub pie3d_label_format: AxisValueFormat,
    pub label_format: AxisValueFormat,
    pub gauge_sections: Vec<GaugeSection>,
    pub gauge_axis_shape: GaugeAxisShape,
    pub gauge_gradual: bool,
    pub gauge_pointer_type: GaugePointerType,
    pub gauge_pointer_image_key: String,
    pub gauge_show_percent: bool,
    pub gauge_percent_font_size: f32,
    pub radial_selected_color: u32,
    pub radial_point_enabled: bool,
    pub radial_point_radius: f32,
    pub heatmap_legend_handle_size: f32,
    pub heatmap_legend_offset_x: f32,
    pub heatmap_legend_offset_y: f32,
    pub color_conditions: Vec<ColorCondition>,
    pub row_carousel: bool,
    pub svg_path_d: String,
    pub path_line_color: u32,
    pub path_line_width: f32,
    pub graph_fill: u32,
    pub graph_auto_rotation: bool,
    pub bar_top_radius: f32,
    pub bar_shape: BarShape,
    pub percent_denominator_mode: PercentDenominatorMode,
    pub percent_denominator_custom: f64,
    pub extended: Option<Box<ExtendedStyle>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ExtendedStyle {
    pub legend_interactive: bool,
    pub legend_font: ChartFont,
    pub legend_page_font: ChartFont,
    pub legend_text_custom_width: f32,
    pub legend_text_spacing: f32,
    pub pie_legend_value_visible: bool,
    pub pie_legend_value_percent: bool,
    pub pie_legend_value_decimals: usize,
    pub pie_legend_value_pad_zeros: bool,
    pub pie_legend_value_unit: String,
    pub pie_legend_value_padding: f32,
    pub pie_legend_unit_padding: f32,
    pub pie_legend_value_size: f32,
    pub pie_legend_value_color: u32,
    pub pie_legend_value_font: ChartFont,
    pub pie_legend_value_decorations: u8,
    pub pie_legend_unit_size: f32,
    pub pie_legend_unit_color: u32,
    pub pie_legend_unit_font: ChartFont,
    pub pie_legend_unit_decorations: u8,

    pub y_label_rotate: f32,
    pub y_pad_zeros: bool,
    pub y_value_scale: f64,
    pub label_unit_size: f32,
    pub label_unit_font: ChartFont,
    pub tooltip_pointer_label_font: ChartFont,

    pub line_label_font: ChartFont,
    pub line_label_follow_color: bool,
    pub line_label_offset_x: f32,
    pub line_label_offset_y: f32,
    pub line_label_percent: bool,
    pub line_label_pad_zeros: bool,
    pub line_label_unit: String,
    pub line_label_unit_size: f32,
    pub line_label_unit_color: u32,
    pub line_label_unit_font: ChartFont,
    pub has_line_label_right: bool,
    pub line_label_right_position: LabelPosition,
    pub line_label_right_size: f32,
    pub line_label_right_font: ChartFont,
    pub line_label_right_color: u32,
    pub line_label_right_follow_color: bool,
    pub line_label_right_offset_x: f32,
    pub line_label_right_offset_y: f32,
    pub line_label_right_tilt: f32,
    pub line_label_right_percent: bool,
    pub line_label_right_decimals: Option<usize>,
    pub line_label_right_pad_zeros: bool,
    pub line_label_right_unit: String,
    pub line_label_right_unit_size: f32,
    pub line_label_right_unit_font: ChartFont,

    pub show_ranking: bool,
    pub ranking_top_only: bool,
    pub ranking_count: usize,
    pub ranking_number_only: bool,
    pub ranking_template: String,
    pub ranking_font: ChartFont,
    pub ranking_font_size: f32,
    pub ranking_color: u32,
    pub ranking_decorations: u8,
    pub ranking_distance: f32,
    pub ranking_offset: f32,
    pub ranking_bg_image_key: String,
    pub ranking_bg_arrow: bool,
    pub ranking_bg_color: u32,
    pub ranking_bg_width: f32,
    pub ranking_bg_height: f32,

    pub pie3d_optimize_mesh: bool,
    pub pie_highlight_outer: bool,
    pub pie_rose_bg_color: u32,
    pub pie_label_inside_percent: bool,
    pub pie_label_inside_decimals: Option<usize>,
    pub pie_label_inside_pad_zeros: bool,
    pub pie_label_inside_unit_size: f32,
    pub pie_label_value_size_outside: f32,

    pub radar_bg_color: u32,
    pub radar_inner_radius: f32,
    pub radar_grid_width: f32,
    pub radar_grid_dash: f32,
    pub radar_grid_colors: Vec<u32>,
    pub radar_grid_fills: Vec<u32>,
    pub radar_radius_label_inside: bool,
    pub radar_range_interval: f64,

    pub gauge_burst_width: f32,
    pub gauge_burst_length: f32,
    pub gauge_scale_color_follow: bool,
    pub gauge_scale_pad_zeros: bool,
    pub gauge_percent_color: u32,
    pub gauge_percent_decimals: Option<usize>,
    pub gauge_percent_pad_zeros: bool,
    pub gauge_value_prefix: String,
    pub gauge_custom_name: String,
    pub water_show_name: bool,
    pub water_label_font: ChartFont,
    pub water_label_decorations: u8,

    pub treemap_border_follows: bool,
    pub treemap_border_colors: Vec<u32>,
    pub treemap_shadow_blur: f32,
    pub treemap_shadow_follows: bool,
    pub treemap_shadow_colors: Vec<u32>,
    pub treemap_shadow_offset_x: f32,
    pub treemap_shadow_offset_y: f32,
    pub bullet_actual_text_visible: bool,
    pub bullet_actual_font_size: f32,
    pub bullet_actual_font_color: u32,
    pub bullet_actual_unit: String,
    pub bullet_target_text_visible: bool,
    pub bullet_target_font_size: f32,
    pub bullet_target_font_color: u32,
    pub bullet_target_unit: String,
    pub gantt_y_tick_interval: usize,
    pub gantt_y_label_interval: usize,
    pub progress_ring_round: bool,
    pub progress_ring_butt: bool,
    pub progress_ring_spacing: f32,
    pub progress_label_follow_color: bool,
    pub waffle_non_square: bool,
    pub bar_border_follow_color: bool,
    pub bar_top_image_single: bool,
    pub bar_top_series_image_keys: Vec<String>,
    pub dynamic_bar_top_image_follow: bool,
    pub interval_top_color: u32,
    pub interval_bottom_color: u32,
    pub interval_cap_width: f32,
    pub interval_cap_height: f32,
    pub interval_cap_radius: f32,
    pub tooltip_position_center: bool,
    pub tooltip_show_unit: bool,
    pub tooltip_unit: String,
    pub tooltip_right_unit: String,
    pub tooltip_unit_color: u32,
    pub tooltip_unit_size: f32,
    pub progress_value: Option<f64>,
    pub progress_data_percent: bool,
    pub water_data_number: bool,
    pub backdrop_is_light: Option<bool>,

    pub label_decorations: u8,
    pub label_unit_decorations: u8,
    pub legend_decorations: u8,
    pub legend_page_decorations: u8,
    pub line_label_decorations: u8,
    pub line_label_unit_decorations: u8,
    pub line_label_right_decorations: u8,
    pub line_label_right_unit_decorations: u8,
    pub tooltip_pointer_label_decorations: u8,
    pub x_label_decorations: u8,
    pub y_label_decorations: u8,
    pub right_label_decorations: u8,
    pub x_label_font: ChartFont,
    pub y_label_font: ChartFont,
    pub right_label_font: ChartFont,
    pub x_label_overflow: u8,
    pub y_label_overflow: u8,
    pub right_label_overflow: u8,
    pub x_show_all_labels: bool,
    pub y_show_all_labels: bool,
    pub x_value_scale: f64,
    pub x_pad_zeros: bool,
    pub right_value_scale: f64,
    pub right_pad_zeros: bool,
    pub x_log_base: f64,
    pub y_log_base: f64,
    pub right_log_base: f64,
    pub right_line_style: LineStyle,
    pub right_label_rotate: f32,
    pub right_grid_width: f32,
    pub right_grid_dash: f32,
    pub x_axis_name: String,
    pub x_axis_name_font: ChartFont,
    pub x_axis_name_size: f32,
    pub x_axis_name_decorations: u8,
    pub x_axis_name_color: u32,
    pub x_axis_name_gap: f32,
    pub y_axis_name: String,
    pub y_axis_name_font: ChartFont,
    pub y_axis_name_size: f32,
    pub y_axis_name_decorations: u8,
    pub y_axis_name_color: u32,
    pub y_axis_name_gap: f32,
    pub y_axis_name_offset: f32,
    pub right_axis_name: String,
    pub right_axis_name_font: ChartFont,
    pub right_axis_name_size: f32,
    pub right_axis_name_decorations: u8,
    pub right_axis_name_color: u32,
    pub right_axis_name_gap: f32,
    pub right_axis_name_offset: f32,
}

impl Default for ExtendedStyle {
    fn default() -> Self {
        Self {
            legend_interactive: true,
            legend_font: ChartFont::Proportional,
            legend_page_font: ChartFont::Proportional,
            legend_text_custom_width: 0.0,
            legend_text_spacing: 0.0,
            pie_legend_value_visible: false,
            pie_legend_value_percent: false,
            pie_legend_value_decimals: 0,
            pie_legend_value_pad_zeros: false,
            pie_legend_value_unit: String::new(),
            pie_legend_value_padding: 4.0,
            pie_legend_unit_padding: 2.0,
            pie_legend_value_size: 12.0,
            pie_legend_value_color: 0,
            pie_legend_value_font: ChartFont::Proportional,
            pie_legend_value_decorations: 0,
            pie_legend_unit_size: 12.0,
            pie_legend_unit_color: 0,
            pie_legend_unit_font: ChartFont::Proportional,
            pie_legend_unit_decorations: 0,
            y_label_rotate: 0.0,
            y_pad_zeros: false,
            y_value_scale: 1.0,
            label_unit_size: 0.0,
            label_unit_font: ChartFont::Proportional,
            tooltip_pointer_label_font: ChartFont::Proportional,
            line_label_font: ChartFont::Proportional,
            line_label_follow_color: false,
            line_label_offset_x: 0.0,
            line_label_offset_y: 0.0,
            line_label_percent: false,
            line_label_pad_zeros: false,
            line_label_unit: String::new(),
            line_label_unit_size: 0.0,
            line_label_unit_color: 0,
            line_label_unit_font: ChartFont::Proportional,
            has_line_label_right: false,
            line_label_right_position: LabelPosition::Outside,
            line_label_right_size: 0.0,
            line_label_right_font: ChartFont::Proportional,
            line_label_right_color: 0,
            line_label_right_follow_color: false,
            line_label_right_offset_x: 0.0,
            line_label_right_offset_y: 0.0,
            line_label_right_tilt: 0.0,
            line_label_right_percent: false,
            line_label_right_decimals: None,
            line_label_right_pad_zeros: false,
            line_label_right_unit: String::new(),
            line_label_right_unit_size: 0.0,
            line_label_right_unit_font: ChartFont::Proportional,
            show_ranking: false,
            ranking_top_only: false,
            ranking_count: 3,
            ranking_number_only: false,
            ranking_template: "NO.{}".to_owned(),
            ranking_font: ChartFont::Proportional,
            ranking_font_size: 12.0,
            ranking_color: 0,
            ranking_decorations: 0,
            ranking_distance: 0.0,
            ranking_offset: 0.0,
            ranking_bg_image_key: String::new(),
            ranking_bg_arrow: false,
            ranking_bg_color: 0,
            ranking_bg_width: 50.0,
            ranking_bg_height: 30.0,
            pie3d_optimize_mesh: false,
            pie_highlight_outer: false,
            pie_rose_bg_color: 0,
            pie_label_inside_percent: false,
            pie_label_inside_decimals: None,
            pie_label_inside_pad_zeros: false,
            pie_label_inside_unit_size: 0.0,
            pie_label_value_size_outside: 0.0,
            radar_bg_color: 0,
            radar_inner_radius: 0.0,
            radar_grid_width: 1.0,
            radar_grid_dash: 4.0,
            radar_grid_colors: Vec::new(),
            radar_grid_fills: Vec::new(),
            radar_radius_label_inside: false,
            radar_range_interval: 0.0,
            gauge_burst_width: 0.0,
            gauge_burst_length: 0.0,
            gauge_scale_color_follow: false,
            gauge_scale_pad_zeros: false,
            gauge_percent_color: 0,
            gauge_percent_decimals: None,
            gauge_percent_pad_zeros: false,
            gauge_value_prefix: String::new(),
            gauge_custom_name: String::new(),
            water_show_name: false,
            water_label_font: ChartFont::Proportional,
            water_label_decorations: 0,
            treemap_border_follows: false,
            treemap_border_colors: Vec::new(),
            treemap_shadow_blur: 0.0,
            treemap_shadow_follows: false,
            treemap_shadow_colors: Vec::new(),
            treemap_shadow_offset_x: 0.0,
            treemap_shadow_offset_y: 0.0,
            bullet_actual_text_visible: false,
            bullet_actual_font_size: 14.0,
            bullet_actual_font_color: 0,
            bullet_actual_unit: String::new(),
            bullet_target_text_visible: false,
            bullet_target_font_size: 14.0,
            bullet_target_font_color: 0,
            bullet_target_unit: String::new(),
            gantt_y_tick_interval: 1,
            gantt_y_label_interval: 1,
            progress_ring_round: false,
            progress_ring_butt: false,
            progress_ring_spacing: 0.0,
            progress_label_follow_color: false,
            waffle_non_square: false,
            bar_border_follow_color: false,
            bar_top_image_single: false,
            bar_top_series_image_keys: Vec::new(),
            dynamic_bar_top_image_follow: false,
            interval_top_color: 0,
            interval_bottom_color: 0,
            interval_cap_width: 0.0,
            interval_cap_height: 0.0,
            interval_cap_radius: 0.0,
            tooltip_position_center: false,
            tooltip_show_unit: false,
            tooltip_unit: String::new(),
            tooltip_right_unit: String::new(),
            tooltip_unit_color: 0,
            tooltip_unit_size: 14.0,
            progress_value: None,
            progress_data_percent: false,
            water_data_number: false,
            backdrop_is_light: None,
            label_decorations: 0,
            label_unit_decorations: 0,
            legend_decorations: 0,
            legend_page_decorations: 0,
            line_label_decorations: 0,
            line_label_unit_decorations: 0,
            line_label_right_decorations: 0,
            line_label_right_unit_decorations: 0,
            tooltip_pointer_label_decorations: 0,
            x_label_decorations: 0,
            y_label_decorations: 0,
            right_label_decorations: 0,
            x_label_font: ChartFont::Proportional,
            y_label_font: ChartFont::Proportional,
            right_label_font: ChartFont::Proportional,
            x_label_overflow: 0,
            y_label_overflow: 0,
            right_label_overflow: 0,
            x_show_all_labels: false,
            y_show_all_labels: false,
            x_value_scale: 1.0,
            x_pad_zeros: false,
            right_value_scale: 1.0,
            right_pad_zeros: false,
            x_log_base: 0.0,
            y_log_base: 0.0,
            right_log_base: 0.0,
            right_line_style: LineStyle::Solid,
            right_label_rotate: 0.0,
            right_grid_width: 0.0,
            right_grid_dash: 0.0,
            x_axis_name: String::new(),
            x_axis_name_font: ChartFont::Proportional,
            x_axis_name_size: 12.0,
            x_axis_name_decorations: 0,
            x_axis_name_color: 0,
            x_axis_name_gap: 0.0,
            y_axis_name: String::new(),
            y_axis_name_font: ChartFont::Proportional,
            y_axis_name_size: 12.0,
            y_axis_name_decorations: 0,
            y_axis_name_color: 0,
            y_axis_name_gap: 0.0,
            y_axis_name_offset: 0.0,
            right_axis_name: String::new(),
            right_axis_name_font: ChartFont::Proportional,
            right_axis_name_size: 12.0,
            right_axis_name_decorations: 0,
            right_axis_name_color: 0,
            right_axis_name_gap: 0.0,
            right_axis_name_offset: 0.0,
        }
    }
}

impl ExtendedStyle {
    fn from_wire(ext: ChartExtendedStyle<'_>) -> Self {
        let valid_font = |font: ChartFont| {
            if font.variant_name().is_some() {
                font
            } else {
                ChartFont::Proportional
            }
        };
        let valid_label_pos = |lp: LabelPosition| {
            if lp.variant_name().is_some() {
                lp
            } else {
                LabelPosition::Outside
            }
        };
        let valid_line = |ls: LineStyle| {
            if ls.variant_name().is_some() {
                ls
            } else {
                LineStyle::Solid
            }
        };
        let trim_axis_name = |raw: Option<&str>| {
            raw.unwrap_or_default()
                .trim()
                .chars()
                .take(64)
                .collect::<String>()
        };
        let template = ext.ranking_template().unwrap_or_default();
        Self {
            legend_interactive: ext.legend_interactive(),
            legend_font: valid_font(ext.legend_font()),
            legend_page_font: valid_font(ext.legend_page_font()),
            legend_text_custom_width: clamp_f32(ext.legend_text_custom_width(), 0.0, 0.0, 500.0),
            legend_text_spacing: clamp_f32(ext.legend_text_spacing(), 0.0, 0.0, 80.0),
            pie_legend_value_visible: ext.pie_legend_value_visible(),
            pie_legend_value_percent: ext.pie_legend_value_percent(),
            pie_legend_value_decimals: usize::from(ext.pie_legend_value_decimals().min(6)),
            pie_legend_value_pad_zeros: ext.pie_legend_value_pad_zeros(),
            pie_legend_value_unit: ext.pie_legend_value_unit().unwrap_or_default().to_owned(),
            pie_legend_value_padding: clamp_f32(ext.pie_legend_value_padding(), 4.0, 0.0, 120.0),
            pie_legend_unit_padding: clamp_f32(ext.pie_legend_unit_padding(), 2.0, 0.0, 120.0),
            pie_legend_value_size: clamp_f32(ext.pie_legend_value_size(), 12.0, 6.0, 72.0),
            pie_legend_value_color: ext.pie_legend_value_color(),
            pie_legend_value_font: valid_font(ext.pie_legend_value_font()),
            pie_legend_value_decorations: ext.pie_legend_value_decorations(),
            pie_legend_unit_size: clamp_f32(ext.pie_legend_unit_size(), 12.0, 6.0, 72.0),
            pie_legend_unit_color: ext.pie_legend_unit_color(),
            pie_legend_unit_font: valid_font(ext.pie_legend_unit_font()),
            pie_legend_unit_decorations: ext.pie_legend_unit_decorations(),

            y_label_rotate: clamp_f32(ext.y_label_rotate(), 0.0, -90.0, 90.0),
            y_pad_zeros: ext.y_pad_zeros(),
            y_value_scale: number(ext.y_value_scale())
                .filter(|v| *v > 0.0)
                .unwrap_or(1.0),
            label_unit_size: clamp_f32(ext.label_unit_size(), 0.0, 0.0, 72.0),
            label_unit_font: valid_font(ext.label_unit_font()),
            tooltip_pointer_label_font: valid_font(ext.tooltip_pointer_label_font()),

            line_label_font: valid_font(ext.line_label_font()),
            line_label_follow_color: ext.line_label_follow_color(),
            line_label_offset_x: clamp_f32(ext.line_label_offset_x(), 0.0, -200.0, 200.0),
            line_label_offset_y: clamp_f32(ext.line_label_offset_y(), 0.0, -200.0, 200.0),
            line_label_percent: ext.line_label_percent(),
            line_label_pad_zeros: ext.line_label_pad_zeros(),
            line_label_unit: ext.line_label_unit().unwrap_or_default().to_owned(),
            line_label_unit_size: clamp_f32(ext.line_label_unit_size(), 0.0, 0.0, 72.0),
            line_label_unit_color: ext.line_label_unit_color(),
            line_label_unit_font: valid_font(ext.line_label_unit_font()),
            has_line_label_right: ext.has_line_label_right(),
            line_label_right_position: valid_label_pos(ext.line_label_right_position()),
            line_label_right_size: clamp_f32(ext.line_label_right_size(), 0.0, 0.0, 72.0),
            line_label_right_font: valid_font(ext.line_label_right_font()),
            line_label_right_color: ext.line_label_right_color(),
            line_label_right_follow_color: ext.line_label_right_follow_color(),
            line_label_right_offset_x: clamp_f32(
                ext.line_label_right_offset_x(),
                0.0,
                -200.0,
                200.0,
            ),
            line_label_right_offset_y: clamp_f32(
                ext.line_label_right_offset_y(),
                0.0,
                -200.0,
                200.0,
            ),
            line_label_right_tilt: clamp_f32(ext.line_label_right_tilt(), 0.0, -90.0, 90.0),
            line_label_right_percent: ext.line_label_right_percent(),
            line_label_right_decimals: opt_decimals(ext.line_label_right_decimals()),
            line_label_right_pad_zeros: ext.line_label_right_pad_zeros(),
            line_label_right_unit: ext.line_label_right_unit().unwrap_or_default().to_owned(),
            line_label_right_unit_size: clamp_f32(ext.line_label_right_unit_size(), 0.0, 0.0, 72.0),
            line_label_right_unit_font: valid_font(ext.line_label_right_unit_font()),

            show_ranking: ext.show_ranking(),
            ranking_top_only: ext.ranking_top_only(),
            ranking_count: usize::from(ext.ranking_count().clamp(1, 1000)),
            ranking_number_only: ext.ranking_number_only(),
            ranking_template: if template.is_empty() {
                "NO.{}".to_owned()
            } else {
                template.to_owned()
            },
            ranking_font: valid_font(ext.ranking_font()),
            ranking_font_size: clamp_f32(ext.ranking_font_size(), 12.0, 6.0, 72.0),
            ranking_color: ext.ranking_color(),
            ranking_decorations: ext.ranking_decorations(),
            ranking_distance: clamp_f32(ext.ranking_distance(), 0.0, -100.0, 200.0),
            ranking_offset: clamp_f32(ext.ranking_offset(), 0.0, -200.0, 200.0),
            ranking_bg_image_key: ext.ranking_bg_image_key().unwrap_or_default().to_owned(),
            ranking_bg_arrow: ext.ranking_bg_arrow(),
            ranking_bg_color: ext.ranking_bg_color(),
            ranking_bg_width: clamp_f32(ext.ranking_bg_width(), 50.0, 4.0, 300.0),
            ranking_bg_height: clamp_f32(ext.ranking_bg_height(), 30.0, 4.0, 300.0),

            pie3d_optimize_mesh: ext.pie3d_optimize_mesh(),
            pie_highlight_outer: ext.pie_highlight_outer(),
            pie_rose_bg_color: ext.pie_rose_bg_color(),
            pie_label_inside_percent: ext.pie_label_inside_percent(),
            pie_label_inside_decimals: opt_decimals(ext.pie_label_inside_decimals()),
            pie_label_inside_pad_zeros: ext.pie_label_inside_pad_zeros(),
            pie_label_inside_unit_size: clamp_f32(ext.pie_label_inside_unit_size(), 0.0, 0.0, 72.0),
            pie_label_value_size_outside: clamp_f32(
                ext.pie_label_value_size_outside(),
                0.0,
                0.0,
                72.0,
            ),

            radar_bg_color: ext.radar_bg_color(),
            radar_inner_radius: clamp_f32(ext.radar_inner_radius(), 0.0, 0.0, 90.0),
            radar_grid_width: clamp_f32(ext.radar_grid_width(), 1.0, 0.0, 20.0),
            radar_grid_dash: clamp_f32(ext.radar_grid_dash(), 4.0, 0.5, 40.0),
            radar_grid_colors: ext
                .radar_grid_colors()
                .map(|v| v.iter().take(32).collect())
                .unwrap_or_default(),
            radar_grid_fills: ext
                .radar_grid_fills()
                .map(|v| v.iter().take(32).collect())
                .unwrap_or_default(),
            radar_radius_label_inside: ext.radar_radius_label_inside(),
            radar_range_interval: number(ext.radar_range_interval())
                .filter(|v| *v > 0.0)
                .unwrap_or(0.0),

            gauge_burst_width: clamp_f32(ext.gauge_burst_width(), 0.0, 0.0, 40.0),
            gauge_burst_length: clamp_f32(ext.gauge_burst_length(), 0.0, 0.0, 100.0),
            gauge_scale_color_follow: ext.gauge_scale_color_follow(),
            gauge_scale_pad_zeros: ext.gauge_scale_pad_zeros(),
            gauge_percent_color: ext.gauge_percent_color(),
            gauge_percent_decimals: opt_decimals(ext.gauge_percent_decimals()),
            gauge_percent_pad_zeros: ext.gauge_percent_pad_zeros(),
            gauge_value_prefix: ext.gauge_value_prefix().unwrap_or_default().to_owned(),
            gauge_custom_name: ext.gauge_custom_name().unwrap_or_default().to_owned(),
            water_show_name: ext.water_show_name(),
            water_label_font: valid_font(ext.water_label_font()),
            water_label_decorations: ext.water_label_decorations(),

            treemap_border_follows: ext.treemap_border_follows(),
            treemap_border_colors: ext
                .treemap_border_colors()
                .map(|v| v.iter().take(64).collect())
                .unwrap_or_default(),
            treemap_shadow_blur: clamp_f32(ext.treemap_shadow_blur(), 0.0, 0.0, 60.0),
            treemap_shadow_follows: ext.treemap_shadow_follows(),
            treemap_shadow_colors: ext
                .treemap_shadow_colors()
                .map(|v| v.iter().take(64).collect())
                .unwrap_or_default(),
            treemap_shadow_offset_x: clamp_f32(ext.treemap_shadow_offset_x(), 0.0, -100.0, 100.0),
            treemap_shadow_offset_y: clamp_f32(ext.treemap_shadow_offset_y(), 0.0, -100.0, 100.0),
            bullet_actual_text_visible: ext.bullet_actual_text_visible(),
            bullet_actual_font_size: clamp_f32(ext.bullet_actual_font_size(), 14.0, 6.0, 72.0),
            bullet_actual_font_color: ext.bullet_actual_font_color(),
            bullet_actual_unit: ext.bullet_actual_unit().unwrap_or_default().to_owned(),
            bullet_target_text_visible: ext.bullet_target_text_visible(),
            bullet_target_font_size: clamp_f32(ext.bullet_target_font_size(), 14.0, 6.0, 72.0),
            bullet_target_font_color: ext.bullet_target_font_color(),
            bullet_target_unit: ext.bullet_target_unit().unwrap_or_default().to_owned(),
            gantt_y_tick_interval: usize::from(ext.gantt_y_tick_interval().max(1)),
            gantt_y_label_interval: usize::from(ext.gantt_y_label_interval().max(1)),
            progress_ring_round: ext.progress_ring_round(),
            progress_ring_butt: ext.progress_ring_butt(),
            progress_ring_spacing: clamp_f32(ext.progress_ring_spacing(), 0.0, 0.0, 100.0),
            progress_label_follow_color: ext.progress_label_follow_color(),
            waffle_non_square: ext.waffle_non_square(),
            bar_border_follow_color: ext.bar_border_follow_color(),
            bar_top_image_single: ext.bar_top_image_single(),
            bar_top_series_image_keys: ext
                .bar_top_series_image_keys()
                .map(|v| {
                    v.iter()
                        .take(MAX_SERIES)
                        .map(|s| s.chars().take(512).collect::<String>())
                        .collect()
                })
                .unwrap_or_default(),
            dynamic_bar_top_image_follow: ext.dynamic_bar_top_image_follow(),
            interval_top_color: ext.interval_top_color(),
            interval_bottom_color: ext.interval_bottom_color(),
            interval_cap_width: clamp_f32(ext.interval_cap_width(), 0.0, 0.0, 400.0),
            interval_cap_height: clamp_f32(ext.interval_cap_height(), 0.0, 0.0, 400.0),
            interval_cap_radius: clamp_f32(ext.interval_cap_radius(), 0.0, 0.0, 100.0),
            tooltip_position_center: ext.tooltip_position_center(),
            tooltip_show_unit: ext.tooltip_show_unit(),
            tooltip_unit: ext.tooltip_unit().unwrap_or_default().to_owned(),
            tooltip_right_unit: ext.tooltip_right_unit().unwrap_or_default().to_owned(),
            tooltip_unit_color: ext.tooltip_unit_color(),
            tooltip_unit_size: clamp_f32(ext.tooltip_unit_size(), 14.0, 6.0, 72.0),
            progress_value: number(f64::from(ext.progress_value())),
            progress_data_percent: ext.progress_data_percent(),
            water_data_number: ext.water_data_number(),
            backdrop_is_light: ext
                .has_backdrop_is_light()
                .then_some(ext.backdrop_is_light()),
            label_decorations: ext.label_decorations(),
            label_unit_decorations: ext.label_unit_decorations(),
            legend_decorations: ext.legend_decorations(),
            legend_page_decorations: ext.legend_page_decorations(),
            line_label_decorations: ext.line_label_decorations(),
            line_label_unit_decorations: ext.line_label_unit_decorations(),
            line_label_right_decorations: ext.line_label_right_decorations(),
            line_label_right_unit_decorations: ext.line_label_right_unit_decorations(),
            tooltip_pointer_label_decorations: ext.tooltip_pointer_label_decorations(),
            x_label_decorations: ext.x_label_decorations(),
            y_label_decorations: ext.y_label_decorations(),
            right_label_decorations: ext.right_label_decorations(),
            x_label_font: valid_font(ext.x_label_font()),
            y_label_font: valid_font(ext.y_label_font()),
            right_label_font: valid_font(ext.right_label_font()),
            x_label_overflow: ext.x_label_overflow().min(2),
            y_label_overflow: ext.y_label_overflow().min(2),
            right_label_overflow: ext.right_label_overflow().min(2),
            x_show_all_labels: ext.x_show_all_labels(),
            y_show_all_labels: ext.y_show_all_labels(),
            x_value_scale: number(ext.x_value_scale())
                .filter(|v| *v > 0.0)
                .unwrap_or(1.0),
            x_pad_zeros: ext.x_pad_zeros(),
            right_value_scale: number(ext.right_value_scale())
                .filter(|v| *v > 0.0)
                .unwrap_or(1.0),
            right_pad_zeros: ext.right_pad_zeros(),
            x_log_base: number(ext.x_log_base())
                .filter(|v| *v > 1.0 && *v <= 1000.0)
                .unwrap_or(0.0),
            y_log_base: number(ext.y_log_base())
                .filter(|v| *v > 1.0 && *v <= 1000.0)
                .unwrap_or(0.0),
            right_log_base: number(ext.right_log_base())
                .filter(|v| *v > 1.0 && *v <= 1000.0)
                .unwrap_or(0.0),
            right_line_style: valid_line(ext.right_line_style()),
            right_label_rotate: clamp_f32(ext.right_label_rotate(), 0.0, -180.0, 180.0),
            right_grid_width: clamp_f32(ext.right_grid_width(), 0.0, 0.0, 40.0),
            right_grid_dash: clamp_f32(ext.right_grid_dash(), 0.0, 0.0, 40.0),
            x_axis_name: trim_axis_name(ext.x_axis_name()),
            x_axis_name_font: valid_font(ext.x_axis_name_font()),
            x_axis_name_size: clamp_f32(ext.x_axis_name_size(), 12.0, 1.0, 120.0),
            x_axis_name_decorations: ext.x_axis_name_decorations(),
            x_axis_name_color: ext.x_axis_name_color(),
            x_axis_name_gap: clamp_f32(ext.x_axis_name_gap(), 0.0, -200.0, 300.0),
            y_axis_name: trim_axis_name(ext.y_axis_name()),
            y_axis_name_font: valid_font(ext.y_axis_name_font()),
            y_axis_name_size: clamp_f32(ext.y_axis_name_size(), 12.0, 1.0, 120.0),
            y_axis_name_decorations: ext.y_axis_name_decorations(),
            y_axis_name_color: ext.y_axis_name_color(),
            y_axis_name_gap: clamp_f32(ext.y_axis_name_gap(), 0.0, -200.0, 300.0),
            y_axis_name_offset: clamp_f32(ext.y_axis_name_shift(), 0.0, -200.0, 300.0),
            right_axis_name: trim_axis_name(ext.right_axis_name()),
            right_axis_name_font: valid_font(ext.right_axis_name_font()),
            right_axis_name_size: clamp_f32(ext.right_axis_name_size(), 12.0, 1.0, 120.0),
            right_axis_name_decorations: ext.right_axis_name_decorations(),
            right_axis_name_color: ext.right_axis_name_color(),
            right_axis_name_gap: clamp_f32(ext.right_axis_name_gap(), 0.0, -200.0, 300.0),
            right_axis_name_offset: clamp_f32(ext.right_axis_name_shift(), 0.0, -200.0, 300.0),
        }
    }
}

impl Style {
    #[must_use]
    pub fn ext(&self) -> &ExtendedStyle {
        static DEFAULT_EXTENDED: std::sync::LazyLock<ExtendedStyle> =
            std::sync::LazyLock::new(ExtendedStyle::default);
        self.extended.as_deref().unwrap_or(&DEFAULT_EXTENDED)
    }
}

impl Default for Chart {
    fn default() -> Self {
        Self {
            layout: ChartLayout::Columns,
            rows: Vec::new(),
            series: Vec::new(),
            palette: Vec::new(),
            style: Style::default(),
            ticks: Vec::new(),
        }
    }
}

impl Default for Series {
    fn default() -> Self {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let offset = ChartSeries::create(
            &mut builder,
            &crate::chart_generated::ChartSeriesArgs::default(),
        );
        builder.finish_minimal(offset);
        let wire = flatbuffers::root::<ChartSeries<'_>>(builder.finished_data())
            .expect("default ChartSeries buffer is valid");
        Self::from_wire(wire)
    }
}

impl Default for Style {
    fn default() -> Self {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let offset = ChartStyle::create(
            &mut builder,
            &crate::chart_generated::ChartStyleArgs::default(),
        );
        builder.finish_minimal(offset);
        let wire = flatbuffers::root::<ChartStyle<'_>>(builder.finished_data())
            .expect("default ChartStyle buffer is valid");
        Self::from_wire(wire)
    }
}

impl Style {
    fn from_wire(style: ChartStyle<'_>) -> Self {
        let mut padding = [None; 4];
        if let Some(pad_vec) = style.padding() {
            for (slot, value) in padding.iter_mut().zip(pad_vec.iter()) {
                *slot = opt_nonneg_f32(value);
            }
        }
        let valid_line = |ls: LineStyle| {
            if ls.variant_name().is_some() {
                ls
            } else {
                LineStyle::Solid
            }
        };
        let valid_point = |ps: PointShape| {
            if ps.variant_name().is_some() {
                ps
            } else {
                PointShape::Circle
            }
        };
        let valid_label_pos = |lp: LabelPosition| {
            if lp.variant_name().is_some() {
                lp
            } else {
                LabelPosition::Outside
            }
        };
        Self {
            foreground: style.foreground(),
            background: style.background(),
            grid: style.grid(),
            show_x: style.show_x(),
            show_y: style.show_y(),
            grid_x: style.grid_x(),
            grid_y: style.grid_y(),
            legend: style.legend(),
            labels: style.labels(),
            tooltip: style.tooltip(),
            tooltip_foreground: style.tooltip_foreground(),
            tooltip_background: style.tooltip_background(),
            tooltip_field_names: [
                style.tooltip_field_x().unwrap_or_default().to_owned(),
                style
                    .tooltip_field_category()
                    .unwrap_or_default()
                    .to_owned(),
                style.tooltip_field_value().unwrap_or_default().to_owned(),
                style.tooltip_field_end().unwrap_or_default().to_owned(),
            ],
            tooltip_field_name_color: style.tooltip_field_name_color(),
            tooltip_field_name_size: clamp_f32(style.tooltip_field_name_size(), 14.0, 6.0, 48.0),
            tooltip_field_value_size: clamp_f32(style.tooltip_field_value_size(), 14.0, 6.0, 48.0),
            tooltip_box_padding: [
                clamp_f32(style.tooltip_box_padding_x(), 10.0, 0.0, 100.0),
                clamp_f32(style.tooltip_box_padding_y(), 5.0, 0.0, 100.0),
            ],
            tooltip_box_radius: clamp_f32(style.tooltip_box_radius(), 5.0, 0.0, 50.0),
            smooth: style.smooth(),
            points: style.points(),
            gradient: style.gradient(),
            inverted: style.inverted(),
            right_axis: style.right_axis(),
            reverse_dual: style.reverse_dual(),
            category_options: style.category_options().map(CategoryStyle::from_wire),
            animate: style.animate(),
            font: clamp_f32(style.font_size(), 12.0, 7.0, 48.0),
            stroke: clamp_f32(style.line_width(), 2.0, 0.0, 24.0),
            marker: clamp_f32(style.point_radius(), 3.0, 1.0, 32.0),
            bubble_time_calendar: style.bubble_time_calendar(),
            bar_width: clamp_f32(style.bar_width(), 0.7, 0.05, 1.0),
            corner: clamp_f32(style.corner(), 0.0, 0.0, 40.0),
            opacity: clamp_f32(style.opacity(), 0.32, 0.0, 1.0),
            inner_radius: clamp_f32(style.inner_radius(), 0.52, 0.0, 0.96),
            minimum: number(style.minimum()),
            maximum: number(style.maximum()),
            right_minimum: number(style.right_minimum()),
            right_maximum: number(style.right_maximum()),
            duration: f64::from(clamp_f32(style.duration(), 3.0, 0.1, 120.0)),
            precision: usize::from(style.precision().min(6)),
            unit: style.unit().unwrap_or_default().to_owned(),

            ref_width: clamp_f32(style.ref_width(), 466.0, 40.0, 4096.0),
            ref_height: clamp_f32(style.ref_height(), 290.0, 40.0, 4096.0),
            padding,
            visible_categories: (style.visible_categories() > 0)
                .then(|| usize::from(style.visible_categories())),
            palette_cycle: style.palette_cycle(),

            legend_position: if style.legend_position().variant_name().is_some() {
                style.legend_position()
            } else {
                LegendPosition::TopRight
            },
            legend_marker: if style.legend_marker().variant_name().is_some() {
                style.legend_marker()
            } else {
                LegendMarker::Circle
            },
            legend_font_size: clamp_f32(style.legend_font_size(), 12.0, 7.0, 48.0),
            legend_color: style.legend_color(),
            legend_marker_size: clamp_f32(style.legend_marker_size(), 10.0, 2.0, 48.0),
            legend_gap: clamp_f32(style.legend_gap(), 10.0, 0.0, 80.0),
            legend_paginated: style.legend_paginated(),
            legend_page_icon_size: clamp_f32(style.legend_page_icon_size(), 12.0, 4.0, 60.0),
            legend_page_icon_color: style.legend_page_icon_color(),
            legend_page_inactive_color: style.legend_page_inactive_color(),
            legend_page_text_size: clamp_f32(style.legend_page_text_size(), 12.0, 6.0, 48.0),
            legend_page_text_color: style.legend_page_text_color(),
            legend_page_item_gap: clamp_f32(style.legend_page_item_gap(), 12.0, 0.0, 100.0),
            legend_page_gap: clamp_f32(style.legend_page_gap(), 12.0, 0.0, 100.0),
            legend_shadow_color: style.legend_shadow_color(),
            legend_shadow_blur: clamp_f32(style.legend_shadow_blur(), 0.0, 0.0, 60.0),
            legend_shadow_offset_x: clamp_f32(style.legend_shadow_offset_x(), 0.0, -100.0, 100.0),
            legend_shadow_offset_y: clamp_f32(style.legend_shadow_offset_y(), 0.0, -100.0, 100.0),
            label_shadow_color: style.label_shadow_color(),
            label_shadow_blur: clamp_f32(style.label_shadow_blur(), 0.0, 0.0, 60.0),
            label_shadow_offset_x: clamp_f32(style.label_shadow_offset_x(), 0.0, -100.0, 100.0),
            label_shadow_offset_y: clamp_f32(style.label_shadow_offset_y(), 0.0, -100.0, 100.0),
            x_label_shadow_color: style.x_label_shadow_color(),
            x_label_shadow_blur: clamp_f32(style.x_label_shadow_blur(), 0.0, 0.0, 60.0),
            x_label_shadow_offset_x: clamp_f32(style.x_label_shadow_offset_x(), 0.0, -100.0, 100.0),
            x_label_shadow_offset_y: clamp_f32(style.x_label_shadow_offset_y(), 0.0, -100.0, 100.0),
            y_label_shadow_color: style.y_label_shadow_color(),
            y_label_shadow_blur: clamp_f32(style.y_label_shadow_blur(), 0.0, 0.0, 60.0),
            y_label_shadow_offset_x: clamp_f32(style.y_label_shadow_offset_x(), 0.0, -100.0, 100.0),
            y_label_shadow_offset_y: clamp_f32(style.y_label_shadow_offset_y(), 0.0, -100.0, 100.0),
            legend_page_left_image_key: style
                .legend_page_left_image_key()
                .unwrap_or_default()
                .to_owned(),
            legend_page_right_image_key: style
                .legend_page_right_image_key()
                .unwrap_or_default()
                .to_owned(),
            legend_max_chars: usize::from(style.legend_max_chars().min(500)),
            label_tilt: clamp_f32(style.label_tilt(), 0.0, -90.0, 90.0),
            line_label_tilt: clamp_f32(style.line_label_tilt(), 0.0, -90.0, 90.0),
            right_label_shadow_color: style.right_label_shadow_color(),
            right_label_shadow_blur: clamp_f32(style.right_label_shadow_blur(), 0.0, 0.0, 60.0),
            right_label_shadow_offset_x: clamp_f32(
                style.right_label_shadow_offset_x(),
                0.0,
                -100.0,
                100.0,
            ),
            right_label_shadow_offset_y: clamp_f32(
                style.right_label_shadow_offset_y(),
                0.0,
                -100.0,
                100.0,
            ),
            tooltip_shadow_color: style.tooltip_shadow_color(),
            tooltip_background_blur: clamp_f32(style.tooltip_background_blur(), 0.0, 0.0, 60.0),
            tooltip_pointer_shadow_offset_x: clamp_f32(
                style.tooltip_pointer_shadow_offset_x(),
                0.0,
                -100.0,
                100.0,
            ),
            tooltip_pointer_shadow_offset_y: clamp_f32(
                style.tooltip_pointer_shadow_offset_y(),
                0.0,
                -100.0,
                100.0,
            ),

            show_x_line: style.show_x_line(),
            x_line_color: style.x_line_color(),
            x_line_width: clamp_f32(style.x_line_width(), 1.0, 0.0, 12.0),
            x_line_style: valid_line(style.x_line_style()),
            show_x_ticks: style.show_x_ticks(),
            x_tick_color: style.x_tick_color(),
            x_tick_width: clamp_f32(style.x_tick_width(), 1.0, 0.0, 12.0),
            x_tick_length: clamp_f32(style.x_tick_length(), 5.0, 0.0, 24.0),
            show_x_label: style.show_x_label(),
            x_label_color: style.x_label_color(),
            x_label_size: clamp_f32(style.x_label_size(), 12.0, 7.0, 48.0),
            x_label_offset: clamp_f32(style.x_label_offset(), 10.0, -40.0, 60.0),
            x_label_rotate: clamp_f32(style.x_label_rotate(), 0.0, -90.0, 90.0),
            x_position: if style.x_position().variant_name().is_some() {
                style.x_position()
            } else {
                XAxisPosition::Bottom
            },

            show_y_line: style.show_y_line(),
            y_line_color: style.y_line_color(),
            y_line_width: clamp_f32(style.y_line_width(), 1.0, 0.0, 12.0),
            y_line_style: valid_line(style.y_line_style()),
            show_y_ticks: style.show_y_ticks(),
            y_tick_color: style.y_tick_color(),
            y_tick_width: clamp_f32(style.y_tick_width(), 1.0, 0.0, 12.0),
            y_tick_length: clamp_f32(style.y_tick_length(), 5.0, 0.0, 24.0),
            show_y_label: style.show_y_label(),
            y_label_color: style.y_label_color(),
            y_label_size: clamp_f32(style.y_label_size(), 12.0, 7.0, 48.0),
            y_label_offset: clamp_f32(style.y_label_offset(), 10.0, -40.0, 60.0),
            y_label_pos: if style.y_label_pos().variant_name().is_some() {
                style.y_label_pos()
            } else {
                AxisLabelPos::Axis
            },
            axis_round_y: style.axis_round_y(),
            axis_interval_y: number(style.axis_interval_y()).filter(|v| *v > 0.0),
            format_y: if style.format_y().variant_name().is_some() {
                style.format_y()
            } else {
                AxisValueFormat::Normal
            },
            y_decimals: opt_decimals(style.y_decimals()),

            show_right_line: style.show_right_line(),
            right_line_color: style.right_line_color(),
            right_line_width: clamp_f32(style.right_line_width(), 1.0, 0.0, 12.0),
            show_right_ticks: style.show_right_ticks(),
            right_tick_color: style.right_tick_color(),
            right_tick_width: clamp_f32(style.right_tick_width(), 1.0, 0.0, 12.0),
            right_tick_length: clamp_f32(style.right_tick_length(), 5.0, 0.0, 24.0),
            show_right_label: style.show_right_label(),
            right_label_color: style.right_label_color(),
            right_label_size: clamp_f32(style.right_label_size(), 12.0, 7.0, 48.0),
            right_label_offset: clamp_f32(style.right_label_offset(), 10.0, -40.0, 60.0),
            right_inverse: style.right_inverse(),
            format_right: if style.format_right().variant_name().is_some() {
                style.format_right()
            } else {
                AxisValueFormat::Normal
            },
            right_decimals: opt_decimals(style.right_decimals()),
            right_interval: number(style.right_interval()).filter(|v| *v > 0.0),
            right_axis_start: (style.right_axis_start() > 0)
                .then(|| usize::from(style.right_axis_start())),

            grid_style_x: valid_line(style.grid_style_x()),
            grid_style_y: valid_line(style.grid_style_y()),
            grid_dash_x: clamp_f32(style.grid_dash_x(), 4.0, 1.0, 32.0),
            grid_dash_y: clamp_f32(style.grid_dash_y(), 4.0, 1.0, 32.0),
            grid_color_x: style.grid_color_x(),
            grid_color_y: style.grid_color_y(),
            grid_width_x: clamp_f32(style.grid_width_x(), 1.0, 0.0, 12.0),
            grid_width_y: clamp_f32(style.grid_width_y(), 1.0, 0.0, 12.0),
            grid_boundary_x: style.grid_boundary_x(),
            show_right_grid: style.show_right_grid(),
            right_grid_style: valid_line(style.right_grid_style()),
            right_grid_color: style.right_grid_color(),

            bar_width_px: opt_pos_f32(style.bar_width_px()).map(|v| v.clamp(1.0, 240.0)),
            bar_group_gap: clamp_f32(style.bar_group_gap(), 10.0, -100.0, 200.0),
            bar_stack_gap: clamp_f32(style.bar_stack_gap(), 0.0, 0.0, 40.0),
            bar_bg_color: style.bar_bg_color(),
            bar_bg_from_zero: style.bar_bg_from_zero(),
            bar_bg_border_color: style.bar_bg_border_color(),
            bar_bg_border_width: clamp_f32(style.bar_bg_border_width(), 0.0, 0.0, 48.0),
            bar_bg_radius: clamp_f32(style.bar_bg_radius(), 0.0, 0.0, 40.0),
            bar_border_color: style.bar_border_color(),
            bar_border_width: clamp_f32(style.bar_border_width(), 0.0, 0.0, 24.0),
            bar_top_shape: style.bar_top_shape(),
            bar_top_height: clamp_f32(style.bar_top_height(), 2.0, 0.5, 24.0),
            bar_top_width: clamp_f32(style.bar_top_width(), 14.0, 1.0, 120.0),
            bar_top_bottom_width: clamp_f32(style.bar_top_bottom_width(), 14.0, 1.0, 120.0),
            bar_top_distance: clamp_f32(style.bar_top_distance(), 0.0, -20.0, 40.0),
            bar_top_color: style.bar_top_color(),
            bar_top_follow_color: style.bar_top_follow_color(),
            bar_top_at_bottom: style.bar_top_at_bottom(),
            bar_divider: style.bar_divider(),
            bar_divider_color: style.bar_divider_color(),
            bar_divider_width: clamp_f32(style.bar_divider_width(), 1.0, 0.0, 12.0),
            bar_divider_at_bottom: style.bar_divider_at_bottom(),
            bar_segments: usize::from(style.bar_segments().min(100)),
            bar_texture_key: style.bar_texture_key().unwrap_or_default().to_owned(),
            bar_bubble_preset: style.bar_bubble_preset().unwrap_or_default().to_owned(),
            bar_bubble_animation: style.bar_bubble_animation().unwrap_or(style.animate()),
            bar_bubble_period: f64::from(clamp_f32(style.bar_bubble_period(), 5.0, 0.2, 120.0)),
            bar_panel_title: style.bar_panel_title().unwrap_or_default().to_owned(),
            waterfall_total_color: style.waterfall_total_color(),
            symbol_shape: if style.symbol_shape().variant_name().is_some() {
                style.symbol_shape()
            } else {
                SymbolShape::Person
            },
            symbol_count: usize::from(style.symbol_count().max(1)),
            symbol_gap: clamp_f32(style.symbol_gap(), 0.0, 0.0, 100.0),
            dynamic_top_dot: style.dynamic_top_dot(),
            bar3d_shape: if style.bar3d_shape().variant_name().is_some() {
                style.bar3d_shape()
            } else {
                Bar3dShape::Cuboid
            },
            bar3d_spacing: clamp_f32(style.bar3d_spacing(), 30.0, 0.0, 100.0),
            bar3d_gap: clamp_f32(style.bar3d_gap(), 10.0, 0.0, 80.0),
            bar3d: style
                .bar3d_options()
                .map_or_else(Bar3dStyle::default, |options| Bar3dStyle {
                    base_zero: options.base_zero(),
                    follow_palette: options.follow_palette(),
                    background: [
                        options.background_front(),
                        options.background_side(),
                        options.background_top(),
                    ],
                    border_width: clamp_f32(options.border_width(), 0.0, 0.0, 20.0),
                    highlight_enabled: options.highlight_enabled(),
                    unselected_opacity: clamp_f32(options.unselected_opacity(), 30.0, 0.0, 100.0)
                        * 0.01,
                    radius: clamp_f32(options.bar3d_radius(), 0.0, 0.0, 48.0),
                    shape_mode: options.bar3d_shape_mode(),
                    zero_removal: options.bar3d_zero_removal(),
                }),
            rain_bar_gap: clamp_f32(style.rain_bar_gap(), 8.0, 0.0, 80.0),
            rain_bars_mode: style.rain_bars_mode(),

            line_style: valid_line(style.line_style()),
            line_shadow_color: style.line_shadow_color(),
            line_shadow_blur: clamp_f32(style.line_shadow_blur(), 0.0, 0.0, 32.0),
            point_shape: valid_point(style.point_shape()),
            point_stroke_width: clamp_f32(style.point_stroke_width(), 0.0, 0.0, 16.0),
            point_stroke_color: style.point_stroke_color(),
            point_glow_color: style.point_glow_color(),
            point_glow_blur: clamp_f32(style.point_glow_blur(), 0.0, 0.0, 32.0),
            interval_color: style.interval_color(),
            interval_show_caps: style.interval_show_caps(),
            range_area_center_value: style.range_area_center_value(),
            boundary_gap: style.boundary_gap(),
            show_stem_lines: style.show_stem_lines(),
            stem_line_color: style.stem_line_color(),
            bubble_min: clamp_f32(style.bubble_min(), 4.0, 1.0, 64.0),
            bubble_max: clamp_f32(style.bubble_max(), 18.0, 1.0, 120.0),
            show_data_zoom: style.show_data_zoom(),
            zoom_height: clamp_f32(style.zoom_height(), 16.0, 4.0, 60.0),
            zoom_bottom: clamp_f32(style.zoom_bottom(), 6.0, 0.0, 60.0),
            zoom_start: clamp_f32(style.zoom_start(), 0.0, 0.0, 1.0),
            zoom_end: clamp_f32(style.zoom_end(), 1.0, 0.0, 1.0),
            zoom_handle_size: clamp_f32(style.zoom_handle_size(), 28.0, 2.0, 40.0),
            zoom_handle_color: style.zoom_handle_color(),
            zoom_background: style.zoom_background(),
            zoom_foreground: style.zoom_foreground(),
            zoom_border_color: style.zoom_border_color(),
            zoom_slider_height: clamp_f32(style.zoom_slider_height(), 5.0, 0.0, 30.0),
            zoom_slider_color: style.zoom_slider_color(),
            zoom_data_line_color: style.zoom_data_line_color(),
            zoom_data_line_width: clamp_f32(style.zoom_data_line_width(), 1.0, 0.0, 10.0),
            zoom_data_area_color: style.zoom_data_area_color(),
            zoom_selected_area_color: style.zoom_selected_area_color(),
            zoom_selected_line_color: style.zoom_selected_line_color(),
            path_closed: style.path_closed(),
            path_svg_viewbox: style.path_svg_viewbox(),
            path_marker_square: style.path_marker_square(),
            path_trail_length: clamp_f32(style.path_trail_length(), 18.0, 1.0, 500.0),
            path_marker_color: style.path_marker_color(),
            river_top: clamp_f32(style.river_top(), 28.0, 0.0, 120.0),
            river_bottom: clamp_f32(style.river_bottom(), 18.0, 0.0, 120.0),
            river_border: clamp_f32(style.river_border(), 0.0, 0.0, 24.0),
            river_border_color: style.river_border_color(),

            label_position: valid_label_pos(style.label_position()),
            label_font_size: clamp_f32(style.label_font_size(), 12.0, 7.0, 64.0),
            label_font: style.label_font(),
            label_color: style.label_color(),
            label_color_mode: style.label_color_mode(),
            pie_label_name_follow_color: style.pie_label_name_follow_color(),
            pie_label_value_color: style.pie_label_value_color(),
            pie3d_label_name_size: clamp_f32(style.pie3d_label_name_size(), 0.0, 0.0, 72.0),
            pie3d_label_name_color: style.pie3d_label_name_color(),
            pie3d_label_name_font: style.pie3d_label_name_font(),
            pie_inner_radius_px: clamp_f32(style.pie_inner_radius_px(), 0.0, 0.0, 4096.0),
            grouped_column_layout: style.grouped_column_layout(),
            label_spacing: clamp_f32(style.label_spacing(), 6.0, -30.0, 60.0),
            label_offset_x: clamp_f32(style.label_offset_x(), 0.0, -80.0, 80.0),
            label_offset_y: clamp_f32(style.label_offset_y(), 0.0, -80.0, 80.0),
            label_pad_zeros: style.label_pad_zeros(),
            label_show_name: style.label_show_name(),
            label_show_value: style.label_show_value(),
            label_multiline: style.label_multiline(),
            label_unit_color: style.label_unit_color(),
            hide_zero_labels: style.hide_zero_labels(),
            show_line_labels: style.show_line_labels(),
            line_label_position: valid_label_pos(style.line_label_position()),
            line_label_size: clamp_f32(style.line_label_size(), 12.0, 7.0, 48.0),
            line_label_color: style.line_label_color(),
            line_label_decimals: opt_decimals(style.line_label_decimals()),

            start_angle: style
                .start_angle()
                .is_finite()
                .then_some(style.start_angle()),
            end_angle: style.end_angle().is_finite().then_some(style.end_angle()),
            segment_gap: clamp_f32(style.segment_gap(), 0.0, 0.0, 45.0),
            pie_size: clamp_f32(style.pie_size(), 100.0, 10.0, 150.0),
            pie_border_width: clamp_f32(style.pie_border_width(), 0.0, 0.0, 24.0),
            pie_border_colors: style
                .pie_border_colors()
                .into_iter()
                .flatten()
                .take(64)
                .collect(),
            pie_show_center_sum: style.pie_show_center_sum(),
            pie_center_sum_label: style.pie_center_sum_label().unwrap_or_default().to_owned(),
            pie_highlight_width: clamp_f32(style.pie_highlight_width(), 0.0, 0.0, 40.0),
            pie_3d_depth: clamp_f32(style.pie_3d_depth(), 10.0, 0.0, 100.0),
            pie_3d_uplift_angle: clamp_f32(style.pie_3d_uplift_angle(), 45.0, -360.0, 360.0),
            pie_3d_uplift_height: clamp_f32(style.pie_3d_uplift_height(), 20.0, 0.0, 200.0),
            pie_3d_label_line_1: clamp_f32(style.pie_3d_label_line_1(), 10.0, 0.0, 120.0),
            pie_3d_label_line_2: clamp_f32(style.pie_3d_label_line_2(), 45.0, 0.0, 160.0),
            pie_3d_center_dist: clamp_f32(style.pie_3d_center_dist(), 73.0, 0.0, 120.0),
            pie_3d_label_line_width: clamp_f32(style.pie_3d_label_line_width(), 1.0, 0.0, 8.0),
            pie_3d_label_line_colors: style
                .pie_3d_label_line_colors()
                .into_iter()
                .flatten()
                .take(64)
                .collect(),

            radar_circle: style.radar_circle(),
            radar_levels: usize::from(style.radar_levels().clamp(1, 12)),
            radar_ccw: style.radar_ccw(),
            radar_start_angle: clamp_f32(style.radar_start_angle(), 90.0, -360.0, 360.0),
            radar_outer_radius: clamp_f32(style.radar_outer_radius(), 70.0, 10.0, 100.0),
            radar_grid_style: valid_line(style.radar_grid_style()),
            radar_grid_color: style.radar_grid_color(),
            radar_area_colors: style
                .radar_area_colors()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            radar_symbol: valid_point(style.radar_symbol()),
            radar_symbol_size: clamp_f32(style.radar_symbol_size(), 6.0, 0.0, 24.0),
            pizza_axis_label: style.pizza_axis_label(),
            pizza_axis_color: style.pizza_axis_color(),

            progress_ring: style.progress_ring(),
            progress_ring_width: clamp_f32(style.progress_ring_width(), 6.0, 0.0, 100.0),
            progress_bg: style.progress_bg(),
            progress_vertical: style.progress_vertical(),
            progress_fill_mode: style.progress_fill_mode().min(2),
            progress_burst_count: usize::from(style.progress_burst_count().clamp(1, 360)),
            progress_burst_gap: clamp_f32(style.progress_burst_gap(), 10.0, 0.0, 300.0),
            progress_burst_background: style.progress_burst_background(),
            progress_corner: clamp_f32(style.progress_corner(), 0.0, 0.0, 300.0),
            progress_end_image_key: style
                .progress_end_image_key()
                .unwrap_or_default()
                .to_owned(),
            progress_end_image_width: clamp_f32(style.progress_end_image_width(), 30.0, 0.0, 512.0),
            progress_end_image_height: clamp_f32(
                style.progress_end_image_height(),
                30.0,
                0.0,
                512.0,
            ),
            progress_label_position: style.progress_label_position().min(2),
            progress_label_number: style.progress_label_number(),
            horizontal_contain_labels: style.horizontal_contain_labels(),
            horizontal_nearest_ticks: style.horizontal_nearest_ticks(),

            gauge_size: clamp_f32(style.gauge_size(), 82.0, 20.0, 100.0),
            gauge_width: clamp_f32(style.gauge_width(), 8.0, 1.0, 60.0),
            gauge_ticks: style.gauge_ticks(),
            gauge_tick_color: style.gauge_tick_color(),
            gauge_tick_width: clamp_f32(style.gauge_tick_width(), 1.0, 0.0, 12.0),
            gauge_tick_length: clamp_f32(style.gauge_tick_length(), 20.0, 0.0, 60.0),
            gauge_scale_step: clamp_f32(style.gauge_scale_step(), 1.0, f32::MIN_POSITIVE, f32::MAX),
            gauge_show_scale: style.gauge_show_scale(),
            gauge_scale_font_size: clamp_f32(style.gauge_scale_font_size(), 12.0, 7.0, 40.0),
            gauge_scale_font_color: style.gauge_scale_font_color(),
            gauge_scale_offset: clamp_f32(style.gauge_scale_offset(), 15.0, -40.0, 60.0),
            gauge_show_pointer: style.gauge_show_pointer(),
            gauge_pointer_length: clamp_f32(style.gauge_pointer_length(), 40.0, 5.0, 100.0),
            gauge_pointer_width: clamp_f32(style.gauge_pointer_width(), 3.0, 0.5, 24.0),
            gauge_pointer_color: style.gauge_pointer_color(),
            gauge_summary: style.gauge_summary().unwrap_or_default().to_owned(),
            gauge_show_name: style.gauge_show_name(),
            gauge_name_color: style.gauge_name_color(),
            gauge_name_size: clamp_f32(style.gauge_name_size(), 12.0, 7.0, 48.0),
            gauge_show_value: style.gauge_show_value(),
            gauge_value_font_size: clamp_f32(style.gauge_value_font_size(), 30.0, 7.0, 72.0),
            gauge_value_color: style.gauge_value_color(),

            water_value: number(style.water_value()),
            water_outline_color: style.water_outline_color(),
            water_outline_width: clamp_f32(style.water_outline_width(), 2.0, 0.0, 40.0),
            water_outline_distance: clamp_f32(style.water_outline_distance(), 8.0, 0.0, 100.0),
            water_gradient_top: style.water_gradient_top(),
            water_gradient_bottom: style.water_gradient_bottom(),
            water_label_inside_color: style.water_label_inside_color(),
            water_label_color: style.water_label_color(),
            water_label_font_size: clamp_f32(style.water_label_font_size(), 30.0, 8.0, 72.0),
            water_shape: match style.water_shape() {
                WaterShape::Circle if style.water_rect() => WaterShape::Rectangle,
                shape if shape.variant_name().is_some() => shape,
                _ => WaterShape::Circle,
            },
            water_label_number: style.water_label_number(),
            water_background_color: style.water_background_color(),
            water_border_color: style.water_border_color(),
            water_border_width: clamp_f32(style.water_border_width(), 2.0, 0.0, 40.0),

            funnel_pyramid: style.funnel_pyramid(),
            funnel_gap: clamp_f32(style.funnel_gap(), 0.0, 0.0, 40.0),
            funnel_border_width: clamp_f32(style.funnel_border_width(), 0.0, 0.0, 16.0),
            funnel_border_color: style.funnel_border_color(),
            funnel_border_radius: clamp_f32(style.funnel_border_radius(), 0.0, 0.0, 40.0),
            funnel_margin: clamp_f32(style.funnel_margin(), 15.0, 0.0, 80.0),

            heatmap_smooth: style.heatmap_smooth(),
            heatmap_cols: usize::from(style.heatmap_cols()),
            heatmap_rows: usize::from(style.heatmap_rows()),
            cell_gap: clamp_f32(style.cell_gap(), 2.0, 0.0, 24.0),
            cell_border_color: style.cell_border_color(),
            cell_border_width: clamp_f32(style.cell_border_width(), 0.0, 0.0, 100.0),
            polar_inner_radius: clamp_f32(style.polar_inner_radius(), 30.0, 0.0, 95.0),
            polar_outer_radius: clamp_f32(style.polar_outer_radius(), 80.0, 5.0, 100.0),
            polar_show_angle_axis: style.polar_show_angle_axis(),
            polar_show_radius_axis: style.polar_show_radius_axis(),

            waffle_column_major: style.waffle_column_major(),
            waffle_auto_grid: style.waffle_auto_grid(),
            waffle_corner_radius: clamp_f32(style.waffle_corner_radius(), 2.0, 0.0, 20.0),
            waffle_size: clamp_f32(style.waffle_size(), 13.0, 2.0, 60.0),
            waffle_item_gap: clamp_f32(style.waffle_item_gap(), 20.0, 0.0, 80.0),

            treemap_spacing: clamp_f32(style.treemap_spacing(), 0.0, 0.0, 24.0),
            treemap_border_radius: clamp_f32(style.treemap_border_radius(), 0.0, 0.0, 32.0),
            treemap_border_width: clamp_f32(style.treemap_border_width(), 0.0, 0.0, 16.0),

            sankey_node_width: clamp_f32(style.sankey_node_width(), 12.0, 2.0, 60.0),
            sankey_node_gap: clamp_f32(style.sankey_node_gap(), 8.0, 0.0, 60.0),
            sankey_link_opacity: clamp_f32(style.sankey_link_opacity(), 0.5, 0.0, 1.0),
            sankey_gradient: style.sankey_gradient(),

            jade_inner_to_outer: style.jade_inner_to_outer(),
            jade_show_track: style.jade_show_track(),
            jade_max_value: number(style.jade_max_value()),
            jade_column_width: clamp_f32(style.jade_column_width(), 6.0, 0.0, 1000.0),
            jade_inner_radius: clamp_f32(style.jade_inner_radius(), 19.0, 0.0, 90.0),
            jade_outer_radius: clamp_f32(style.jade_outer_radius(), 90.0, 10.0, 100.0),

            bullet_range_colors: style
                .bullet_range_colors()
                .into_iter()
                .flatten()
                .take(16)
                .collect(),
            bullet_actual_color: style.bullet_actual_color(),
            bullet_target_color: style.bullet_target_color(),
            bullet_actual_width: clamp_f32(style.bullet_actual_width(), 4.0, 1.0, 48.0),
            bullet_target_width: clamp_f32(style.bullet_target_width(), 26.0, 2.0, 80.0),
            bullet_target_stroke: clamp_f32(style.bullet_target_stroke(), 3.0, 0.5, 24.0),
            bullet_range_labels: style
                .bullet_range_labels()
                .into_iter()
                .flatten()
                .take(16)
                .map(ToOwned::to_owned)
                .collect(),
            bullet_show_range_labels: style.bullet_show_range_labels(),

            gantt_x_top: style.gantt_x_top(),
            gantt_visible_rows: (style.gantt_visible_rows() > 0)
                .then(|| usize::from(style.gantt_visible_rows())),
            sunburst_radial_labels: style.sunburst_radial_labels(),
            box_width: opt_pos_f32(style.box_width()),
            box_border: clamp_f32(style.box_border(), 1.4, 0.0, 12.0),
            path_fit_square: style.path_fit_square(),
            path_loop: style.path_loop(),
            path_show_marker: style.path_show_marker(),
            path_trail: style.path_trail(),
            path_trail_width: clamp_f32(style.path_trail_width(), 3.0, 0.5, 20.0),
            path_category_x: style.path_category_x(),
            pizza_slice_mode: style.pizza_slice_mode(),
            pizza_axis_width: clamp_f32(style.pizza_axis_width(), 1.0, 0.0, 20.0),
            pizza_label_color: style.pizza_label_color(),
            pizza_label_size: clamp_f32(style.pizza_label_size(), 12.0, 6.0, 120.0),
            pizza_label_offset: clamp_f32(style.pizza_label_offset(), 1.0, -100.0, 200.0),
            pizza_label_font: style.pizza_label_font(),
            pizza_label_bold: style.pizza_label_bold(),
            pizza_label_italic: style.pizza_label_italic(),
            sunburst_depth: usize::from(style.sunburst_depth().clamp(1, 8)),
            sunburst_tangent_labels: style.sunburst_tangent_labels(),
            sunburst_min_label_angle: clamp_f32(style.sunburst_min_label_angle(), 0.0, 0.0, 360.0),
            path_nice_axes: style.path_nice_axes(),
            path_label_name: style.path_label_name(),
            path_animation_delay: f64::from(clamp_f32(
                style.path_animation_delay(),
                0.0,
                0.0,
                60.0,
            )),
            river_top_down: style.river_top_down(),
            stream_gradient_demo: style.stream_gradient_demo(),
            reference_values: style
                .reference_values()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            reference_colors: style
                .reference_colors()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            reference_styles: style
                .reference_styles()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            highlight_series_colors: style
                .highlight_series_colors()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            highlight_border_colors: style
                .highlight_border_colors()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            highlight_border_widths: style
                .highlight_border_widths()
                .into_iter()
                .flatten()
                .take(32)
                .map(|width| {
                    if width.is_finite() && width > 0.0 {
                        width
                    } else {
                        0.0
                    }
                })
                .collect(),
            highlight_text_colors: style
                .highlight_text_colors()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            highlight_text_sizes: style
                .highlight_text_sizes()
                .into_iter()
                .flatten()
                .take(32)
                .map(|size| {
                    if size.is_finite() && size > 0.0 {
                        size
                    } else {
                        0.0
                    }
                })
                .collect(),
            stream_tooltip_axis_trigger: style.stream_tooltip_axis_trigger(),
            stream_tooltip_show_title: style.stream_tooltip_show_title(),
            funnel_rectangle: style.funnel_rectangle(),
            funnel_reverse: style.funnel_reverse(),
            calendar_axes: style.calendar_axes(),
            calendar_start: style.calendar_start().unwrap_or_default().to_owned(),
            calendar_end: style.calendar_end().unwrap_or_default().to_owned(),
            calendar_show_year: style.calendar_show_year(),
            calendar_separator_color: style.calendar_separator_color(),
            calendar_separator_width: clamp_f32(style.calendar_separator_width(), 1.0, 0.0, 100.0),
            heat_legend_length: clamp_f32(style.heat_legend_length(), 100.0, 16.0, 2000.0),
            heat_legend_horizontal: style.heat_legend_horizontal(),
            polar_angle_offset: clamp_f32(style.polar_angle_offset(), 5.0, -50.0, 100.0),
            polar_radius_offset: clamp_f32(style.polar_radius_offset(), 1.0, -50.0, 100.0),
            gauge_pointer_radius: clamp_f32(style.gauge_pointer_radius(), 5.0, 0.0, 40.0),
            gauge_pointer_cap_color: style.gauge_pointer_cap_color(),
            gauge_pointer_cap: style.gauge_pointer_cap(),
            water_amplitude: clamp_f32(style.water_amplitude(), 10.0, 0.0, 100.0),
            water_wavelength: clamp_f32(style.water_wavelength(), 80.0, 1.0, 2000.0),
            water_moves_left: style.water_moves_left(),
            pie_3d_tilt: clamp_f32(style.pie_3d_tilt(), 26.0, 5.0, 85.0),
            pie_3d_inner_multiple: clamp_f32(style.pie_3d_inner_multiple(), 2.0, 0.5, 10.0),
            gauge_fill_by_value: style.gauge_fill_by_value(),
            gauge_name_above: style.gauge_name_above(),
            gauge_name_offset: clamp_f32(style.gauge_name_offset(), 0.0, -200.0, 200.0),
            gauge_value_offset: style
                .gauge_value_offset()
                .is_finite()
                .then(|| style.gauge_value_offset().clamp(-200.0, 200.0)),
            gauge_value_bold: style.gauge_value_bold(),
            gauge_scale_decimals: usize::from(style.gauge_scale_decimals().min(6)),
            gauge_scale_percent: style.gauge_scale_percent(),
            racing_play_revision: style.racing_play_revision(),
            racing_delay: f64::from(clamp_f32(style.racing_delay(), 1.0, 0.0, 60.0)),
            racing_show_period: style.racing_show_period(),
            bubble_size_data: style.bubble_size_data(),
            bubble_scale: clamp_f32(style.bubble_scale(), 1.0, 0.1, 4.0),
            gantt_height: clamp_f32(style.gantt_height(), 0.0, 0.0, 500.0),
            gantt_custom_height: style.gantt_custom_height(),
            gantt_tick_offset: number(style.gantt_tick_offset()).unwrap_or_default(),
            gantt_calendar_period: style.gantt_calendar_period(),
            gantt_visible_periods: usize::from(style.gantt_visible_periods().clamp(1, 30)),
            gantt_window_roll: style.gantt_window_roll(),
            gantt_scroll_x: style.gantt_scroll_x(),
            gantt_scroll_y: style.gantt_scroll_y(),
            bullet_axis_divisions: opt_pos_f32(style.bullet_axis_divisions())
                .map(|n| n.clamp(1.0, 10.0)),
            bullet_band_height: clamp_f32(style.bullet_band_height(), 80.0, 0.0, 180.0),
            bullet_calibration_space: clamp_f32(style.bullet_calibration_space(), 50.0, 0.0, 180.0),
            bullet_category_color: style.bullet_category_color(),
            bullet_category_size: clamp_f32(style.bullet_category_size(), 12.0, 0.0, 180.0),

            theme: if style.theme().variant_name().is_some() {
                style.theme()
            } else {
                ChartTheme::Dark
            },
            flow_enabled: style.flow_enabled(),
            flow_color: style.flow_color(),
            flow_speed: clamp_f32(style.flow_speed(), 1.0, 0.05, 20.0),
            tooltip_pointer_label: style.tooltip_pointer_label(),
            tooltip_pointer_label_color: style.tooltip_pointer_label_color(),
            tooltip_pointer_label_size: clamp_f32(
                style.tooltip_pointer_label_size(),
                12.0,
                6.0,
                48.0,
            ),
            tooltip_pointer_label_bg: style.tooltip_pointer_label_bg(),
            tooltip_pointer_shadow_color: style.tooltip_pointer_shadow_color(),
            tooltip_pointer_shadow_blur: clamp_f32(
                style.tooltip_pointer_shadow_blur(),
                0.0,
                0.0,
                64.0,
            ),
            zoom_text_color: style.zoom_text_color(),
            reference_line_names: style
                .reference_line_names()
                .into_iter()
                .flatten()
                .take(32)
                .map(ToOwned::to_owned)
                .collect(),
            reference_line_widths: style
                .reference_line_widths()
                .into_iter()
                .flatten()
                .take(32)
                .map(|w| if w.is_finite() && w > 0.0 { w } else { 0.0 })
                .collect(),
            highlight_unit_colors: style
                .highlight_unit_colors()
                .into_iter()
                .flatten()
                .take(32)
                .collect(),
            highlight_unit_sizes: style
                .highlight_unit_sizes()
                .into_iter()
                .flatten()
                .take(32)
                .map(|size| {
                    if size.is_finite() && size > 0.0 {
                        size
                    } else {
                        0.0
                    }
                })
                .collect(),
            bar_top_shape_type: if style.bar_top_shape_type().variant_name().is_some() {
                style.bar_top_shape_type()
            } else {
                TopShapeType::Polygon
            },
            bar_top_shape_image_key: style
                .bar_top_shape_image_key()
                .unwrap_or_default()
                .to_owned(),
            bar_top_shape_highlight_image_key: style
                .bar_top_shape_highlight_image_key()
                .unwrap_or_default()
                .to_owned(),
            bar_top_shape_image_width: clamp_f32(
                style.bar_top_shape_image_width(),
                14.0,
                1.0,
                256.0,
            ),
            bar_top_shape_image_height: clamp_f32(
                style.bar_top_shape_image_height(),
                6.0,
                1.0,
                256.0,
            ),
            bar_top_shape_image_opacity: clamp_f32(
                style.bar_top_shape_image_opacity(),
                100.0,
                0.0,
                100.0,
            ),
            dynamic_bar_top_image_enabled: style.dynamic_bar_top_image_enabled(),
            dynamic_bar_top_image_key: style
                .dynamic_bar_top_image_key()
                .unwrap_or_default()
                .to_owned(),
            dynamic_bar_top_image_width: clamp_f32(
                style.dynamic_bar_top_image_width(),
                16.0,
                1.0,
                256.0,
            ),
            dynamic_bar_top_image_height: clamp_f32(
                style.dynamic_bar_top_image_height(),
                16.0,
                1.0,
                256.0,
            ),
            dynamic_bar_top_image_offset_x: clamp_f32(
                style.dynamic_bar_top_image_offset_x(),
                0.0,
                -200.0,
                200.0,
            ),
            dynamic_bar_top_image_offset_y: clamp_f32(
                style.dynamic_bar_top_image_offset_y(),
                0.0,
                -200.0,
                200.0,
            ),
            bar_texture_animation: style.bar_texture_animation(),
            pie_ring_ratio: clamp_f32(style.pie_ring_ratio(), 100.0, 5.0, 100.0),
            pie_ring_round: style.pie_ring_round(),
            pie_ring_bg_size: clamp_f32(style.pie_ring_bg_size(), 30.0, 0.0, 100.0),
            pie_ring_bg_color: style.pie_ring_bg_color(),
            pie_decoration_show: style.pie_decoration_show(),
            pie_decoration_type: if style.pie_decoration_type().variant_name().is_some() {
                style.pie_decoration_type()
            } else {
                PieDecorationType::Image
            },
            pie_decoration_image_key: style
                .pie_decoration_image_key()
                .unwrap_or_default()
                .to_owned(),
            pie_decoration_text: style.pie_decoration_text().unwrap_or_default().to_owned(),
            pie_decoration_width: clamp_f32(style.pie_decoration_width(), 60.0, 1.0, 800.0),
            pie_decoration_height: clamp_f32(style.pie_decoration_height(), 60.0, 1.0, 800.0),
            pie_decoration_inner_radius: clamp_f32(
                style.pie_decoration_inner_radius(),
                30.0,
                0.0,
                500.0,
            ),
            pie_decoration_outer_radius: clamp_f32(
                style.pie_decoration_outer_radius(),
                60.0,
                0.0,
                800.0,
            ),
            pie_decoration_opacity: clamp_f32(style.pie_decoration_opacity(), 100.0, 0.0, 100.0),
            pie_decoration_direction: if style.pie_decoration_direction().variant_name().is_some() {
                style.pie_decoration_direction()
            } else {
                RotationDirection::Cw
            },
            pie_decoration_speed: clamp_f32(style.pie_decoration_speed(), 10.0, 0.0, 360.0),
            pie_highlight_color: style.pie_highlight_color(),
            pie_highlight_follow_color: style.pie_highlight_follow_color(),
            pie_glow_color: style.pie_glow_color(),
            pie_glow_blur: clamp_f32(style.pie_glow_blur(), 0.0, 0.0, 64.0),
            pie_label_inside_name: style.pie_label_inside_name(),
            pie_label_inside_value: style.pie_label_inside_value(),
            pie_label_inside_size: clamp_f32(style.pie_label_inside_size(), 12.0, 6.0, 48.0),
            pie_label_inside_color: style.pie_label_inside_color(),
            pie3d_background_color: style.pie3d_background_color(),
            pie3d_label_line_color: style.pie3d_label_line_color(),
            pie3d_label_name_max_len: usize::from(style.pie3d_label_name_max_len()),
            pie3d_label_auto_align: style.pie3d_label_auto_align(),
            pie3d_label_auto_line: style.pie3d_label_auto_line(),
            pie3d_label_auto_vertical_distance: clamp_f32(
                style.pie3d_label_auto_vertical_distance(),
                0.0,
                0.0,
                200.0,
            ),
            pie3d_label_auto_horizontal_distance: clamp_f32(
                style.pie3d_label_auto_horizontal_distance(),
                0.0,
                -200.0,
                200.0,
            ),
            pie3d_label_format: if style.pie3d_label_format().variant_name().is_some() {
                style.pie3d_label_format()
            } else {
                AxisValueFormat::Normal
            },
            label_format: if style.label_format().variant_name().is_some() {
                style.label_format()
            } else {
                AxisValueFormat::Normal
            },
            gauge_sections: style
                .gauge_sections()
                .into_iter()
                .flatten()
                .take(32)
                .map(|section| GaugeSection {
                    color: section.color(),
                    stop: clamp_f32(section.stop(), 1.0, 0.0, 1.0),
                })
                .collect(),
            gauge_axis_shape: if style.gauge_axis_shape().variant_name().is_some() {
                style.gauge_axis_shape()
            } else {
                GaugeAxisShape::Butt
            },
            gauge_gradual: style.gauge_gradual(),
            gauge_pointer_type: if style.gauge_pointer_type().variant_name().is_some() {
                style.gauge_pointer_type()
            } else {
                GaugePointerType::Normal
            },
            gauge_pointer_image_key: style
                .gauge_pointer_image_key()
                .unwrap_or_default()
                .to_owned(),
            gauge_show_percent: style.gauge_show_percent(),
            gauge_percent_font_size: clamp_f32(style.gauge_percent_font_size(), 18.0, 6.0, 72.0),
            radial_selected_color: style.radial_selected_color(),
            radial_point_enabled: style.radial_point_enabled(),
            radial_point_radius: clamp_f32(style.radial_point_radius(), 4.0, 1.0, 32.0),
            heatmap_legend_handle_size: clamp_f32(
                style.heatmap_legend_handle_size(),
                110.0,
                16.0,
                1000.0,
            ),
            heatmap_legend_offset_x: clamp_f32(style.heatmap_legend_offset_x(), 0.0, -500.0, 500.0),
            heatmap_legend_offset_y: clamp_f32(style.heatmap_legend_offset_y(), 0.0, -500.0, 500.0),
            color_conditions: style
                .color_conditions()
                .into_iter()
                .flatten()
                .take(64)
                .map(|rule| ColorCondition {
                    series: rule.series(),
                    op: if rule.op().variant_name().is_some() {
                        rule.op()
                    } else {
                        ColorConditionOp::Eq
                    },
                    value: number(rule.value()).unwrap_or(0.0),
                    max_value: number(rule.max_value()).unwrap_or(0.0),
                    color: rule.color(),
                    border_color: rule.border_color(),
                    matched_rows: rule
                        .matched_rows()
                        .into_iter()
                        .flatten()
                        .filter(|idx| *idx >= 0)
                        .map(|idx| idx as usize)
                        .take(MAX_ROWS)
                        .collect(),
                })
                .collect(),
            row_carousel: style.row_carousel(),
            svg_path_d: style.svg_path_d().unwrap_or_default().to_owned(),
            path_line_color: style.path_line_color(),
            path_line_width: clamp_f32(style.path_line_width(), 2.0, 0.25, 24.0),
            graph_fill: style.graph_fill(),
            graph_auto_rotation: style.graph_auto_rotation(),
            bar_top_radius: clamp_f32(style.bar_top_radius(), 6.0, 0.5, 100.0),
            bar_shape: if style.bar_shape().variant_name().is_some() {
                style.bar_shape()
            } else {
                BarShape::Bar
            },
            percent_denominator_mode: if style.percent_denominator_mode().variant_name().is_some() {
                style.percent_denominator_mode()
            } else {
                PercentDenominatorMode::Sum
            },
            percent_denominator_custom: number(style.percent_denominator_custom())
                .filter(|v| v.abs() > 0.0)
                .unwrap_or(100.0),
            extended: style
                .extended()
                .map(|ext| Box::new(ExtendedStyle::from_wire(ext))),
        }
    }
}

/// Verify and decode a DigitalTwin chart snapshot.
///
/// # Errors
/// Returns an error for malformed data, unsupported layouts, or a missing style.
pub fn decode_chart(bytes: &[u8]) -> Result<Chart, String> {
    if !(8..=MAX_WIRE_SIZE).contains(&bytes.len())
        || !wire::chart_snapshot_buffer_has_identifier(bytes)
    {
        return Err("无效的 DTCH 图表快照".into());
    }
    let options = VerifierOptions {
        max_depth: 24,
        max_tables: MAX_ROWS * 4 + MAX_SERIES * 8 + 64,
        max_apparent_size: MAX_WIRE_SIZE,
        ..VerifierOptions::default()
    };
    let snapshot = wire::root_as_chart_snapshot_with_opts(&options, bytes)
        .map_err(|error| format!("无效的图表数据：{error}"))?;
    let layout = snapshot.layout();
    if layout.variant_name().is_none() {
        return Err("无法识别图表布局".into());
    }
    let style = snapshot.style().ok_or("图表缺少样式")?;
    Ok(Chart {
        layout,
        rows: snapshot
            .rows()
            .into_iter()
            .flatten()
            .map(Row::from_wire)
            .collect(),
        series: snapshot
            .series()
            .into_iter()
            .flatten()
            .take(MAX_SERIES)
            .map(Series::from_wire)
            .collect(),
        palette: snapshot.palette().into_iter().flatten().take(64).collect(),
        style: Style::from_wire(style),
        ticks: snapshot
            .ticks()
            .into_iter()
            .flatten()
            .take(32)
            .filter_map(|tick| {
                Some(Tick {
                    position: number(tick.position())?,
                    label: tick.label().unwrap_or_default().to_owned(),
                })
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart_generated::{
        ChartRowArgs, ChartSeriesArgs, ChartSnapshot, ChartSnapshotArgs, ChartStyleArgs,
    };

    #[test]
    fn donut3d_zero_label_center_distance_survives_flatbuffer_decoding() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                pie_3d_center_dist: 0.0,
                ..Default::default()
            },
        );
        let chart = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: ChartLayout::Donut3d,
                style: Some(style),
                ..Default::default()
            },
        );
        wire::finish_chart_snapshot_buffer(&mut builder, chart);
        let chart = decode_chart(builder.finished_data()).expect("valid donut chart snapshot");
        assert_eq!(chart.style.pie_3d_center_dist, 0.0);
    }

    #[test]
    fn verifies_layout_and_nullable_series_values() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let values = builder.create_vector(&[-12.0, f64::NAN, 3.5]);
        let row = ChartRow::create(
            &mut builder,
            &ChartRowArgs {
                values: Some(values),
                is_total: true,
                waterfall_start: 10.0,
                waterfall_end: 25.0,
                ..Default::default()
            },
        );
        let rows = builder.create_vector(&[row]);
        let series_label = builder.create_string("值1");
        let series_item = ChartSeries::create(
            &mut builder,
            &ChartSeriesArgs {
                label: Some(series_label),
                color: 0x1087_e4ff,
                line_style: LineStyle::Dashed,
                gradient_start: 0x47c5_eeff,
                gradient_mid: 0x1087_e4ff,
                gradient_end: 0x1087_e400,
                gradient_mid_pos: 0.5,
                gradient_angle: 90.0,
                ..Default::default()
            },
        );
        let series = builder.create_vector(&[series_item]);
        let padding = builder.create_vector(&[24.0, f32::NAN, 52.0, 12.0]);
        let tex_key = builder.create_string("data-wind:blue-pulse");
        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                ref_width: 809.0,
                ref_height: 451.0,
                padding: Some(padding),
                bar_width_px: 8.0,
                legend_position: LegendPosition::TopCenter,
                legend_marker: LegendMarker::LineSquareEmpty,
                point_shape: PointShape::Diamond,
                bar_texture_key: Some(tex_key),
                ..Default::default()
            },
        );
        let chart = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: ChartLayout::RangeColumns,
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                ..Default::default()
            },
        );
        wire::finish_chart_snapshot_buffer(&mut builder, chart);
        let chart = decode_chart(builder.finished_data()).expect("valid chart snapshot");
        assert_eq!(chart.layout, ChartLayout::RangeColumns);
        assert_eq!(chart.rows[0].values, [Some(-12.0), None, Some(3.5)]);
        assert!(chart.rows[0].is_total);
        assert_eq!(chart.rows[0].waterfall_start, Some(10.0));
        assert_eq!(chart.rows[0].waterfall_end, Some(25.0));
        assert_eq!(chart.series[0].line_style, LineStyle::Dashed);
        assert_eq!(chart.series[0].gradient_angle, Some(90.0));
        assert_eq!(chart.style.ref_width, 809.0);
        assert_eq!(chart.style.ref_height, 451.0);
        assert_eq!(
            chart.style.padding,
            [Some(24.0), None, Some(52.0), Some(12.0)]
        );
        assert_eq!(chart.style.bar_width_px, Some(8.0));
        assert_eq!(chart.style.legend_position, LegendPosition::TopCenter);
        assert_eq!(chart.style.legend_marker, LegendMarker::LineSquareEmpty);
        assert_eq!(chart.style.point_shape, PointShape::Diamond);
        assert_eq!(chart.style.bar_texture_key, "data-wind:blue-pulse");
        assert!(decode_chart(&builder.finished_data()[..9]).is_err());
        assert!(decode_chart(b"12345678").is_err());
    }

    #[test]
    fn decodes_m2_schema_fields_and_roundtrips_defaults() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let values = builder.create_vector(&[42.0_f64, 18.0]);
        let row_label = builder.create_string("RowA");
        let row_img = builder.create_string("bubble-img-1");
        let row = ChartRow::create(
            &mut builder,
            &ChartRowArgs {
                label: Some(row_label),
                values: Some(values),
                image_key: Some(row_img),
                ..Default::default()
            },
        );
        let rows = builder.create_vector(&[row]);

        let gauge_sec = wire::GaugeScaleSection::create(
            &mut builder,
            &wire::GaugeScaleSectionArgs {
                color: 0x22c5_5eff,
                stop: 0.65,
            },
        );
        let gauge_sections = builder.create_vector(&[gauge_sec]);
        let matched_rows = builder.create_vector(&[0_i32, 2_i32]);
        let cond_rule = wire::ColorConditionRule::create(
            &mut builder,
            &wire::ColorConditionRuleArgs {
                series: 0,
                op: ColorConditionOp::Between,
                value: 10.0,
                max_value: 50.0,
                color: 0xef44_44ff,
                border_color: 0xffff_ffff,
                matched_rows: Some(matched_rows),
            },
        );
        let color_conditions = builder.create_vector(&[cond_rule]);
        let ref_name = builder.create_string("目标线");
        let reference_line_names = builder.create_vector(&[ref_name]);
        let reference_line_widths = builder.create_vector(&[2.5_f32]);
        let highlight_unit_colors = builder.create_vector(&[0x38bd_f8ff_u32]);
        let highlight_unit_sizes = builder.create_vector(&[14.0_f32]);
        let svg_d = builder.create_string("M0 0 L100 0 L100 100 Z");
        let bar3d_options = wire::Bar3dOptions::create(
            &mut builder,
            &wire::Bar3dOptionsArgs {
                bar3d_radius: 6.0,
                bar3d_shape_mode: 1,
                bar3d_zero_removal: true,
                ..Default::default()
            },
        );
        let top_img = builder.create_string("top-img");
        let dyn_img = builder.create_string("dyn-img");
        let dec_img = builder.create_string("dec-img");
        let ptr_img = builder.create_string("ptr-img");
        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                theme: ChartTheme::Light,
                flow_enabled: true,
                flow_color: 0x0ea5_e9ff,
                flow_speed: 2.5,
                tooltip_pointer_label: true,
                tooltip_pointer_label_color: 0x1118_27ff,
                tooltip_pointer_label_size: 13.0,
                tooltip_pointer_label_bg: 0xe2e8_f0ff,
                tooltip_pointer_shadow_color: 0x0000_0055,
                tooltip_pointer_shadow_blur: 8.0,
                zoom_text_color: 0x3341_55ff,
                reference_line_names: Some(reference_line_names),
                reference_line_widths: Some(reference_line_widths),
                highlight_unit_colors: Some(highlight_unit_colors),
                highlight_unit_sizes: Some(highlight_unit_sizes),
                bar_top_shape_type: TopShapeType::Image,
                bar_top_shape_image_key: Some(top_img),
                dynamic_bar_top_image_enabled: true,
                dynamic_bar_top_image_key: Some(dyn_img),
                bar_texture_animation: true,
                pie_ring_ratio: 80.0,
                pie_ring_round: true,
                pie_ring_bg_size: 40.0,
                pie_ring_bg_color: 0x1e29_3bff,
                pie_decoration_show: true,
                pie_decoration_type: PieDecorationType::Image,
                pie_decoration_image_key: Some(dec_img),
                pie_decoration_direction: RotationDirection::Ccw,
                pie_decoration_speed: 15.0,
                pie_highlight_color: 0xfacc_15ff,
                pie_highlight_follow_color: false,
                pie_glow_color: 0x38bd_f8ff,
                pie_glow_blur: 12.0,
                pie_label_inside_name: true,
                pie_label_inside_value: true,
                pie3d_background_color: 0x0f17_2aff,
                pie3d_label_line_color: 0x94a3_b8ff,
                pie3d_label_name_max_len: 8,
                gauge_sections: Some(gauge_sections),
                gauge_axis_shape: GaugeAxisShape::Round,
                gauge_gradual: true,
                gauge_pointer_type: GaugePointerType::Image,
                gauge_pointer_image_key: Some(ptr_img),
                gauge_show_percent: true,
                gauge_percent_font_size: 20.0,
                radial_selected_color: 0xf973_16ff,
                radial_point_enabled: true,
                radial_point_radius: 6.0,
                heatmap_legend_handle_size: 140.0,
                heatmap_legend_offset_x: 12.0,
                heatmap_legend_offset_y: -8.0,
                color_conditions: Some(color_conditions),
                row_carousel: true,
                svg_path_d: Some(svg_d),
                path_line_color: 0x14b8_a6ff,
                path_line_width: 3.5,
                graph_fill: 0x14b8_a633,
                graph_auto_rotation: true,
                bar3d_options: Some(bar3d_options),
                label_color_mode: true,
                ..Default::default()
            },
        );
        let chart = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: ChartLayout::Columns3d,
                rows: Some(rows),
                style: Some(style),
                ..Default::default()
            },
        );
        wire::finish_chart_snapshot_buffer(&mut builder, chart);
        let decoded = decode_chart(builder.finished_data()).expect("valid m2 chart");
        assert_eq!(decoded.rows[0].image_key, "bubble-img-1");
        assert_eq!(decoded.style.theme, ChartTheme::Light);
        assert!(decoded.style.flow_enabled);
        assert_eq!(decoded.style.flow_color, 0x0ea5_e9ff);
        assert!(decoded.style.tooltip_pointer_label);
        assert_eq!(decoded.style.reference_line_names, vec!["目标线"]);
        assert_eq!(decoded.style.reference_line_widths, vec![2.5]);
        assert_eq!(decoded.style.bar_top_shape_type, TopShapeType::Image);
        assert!(decoded.style.bar_texture_animation);
        assert_eq!(decoded.style.pie_ring_ratio, 80.0);
        assert!(decoded.style.pie_ring_round);
        assert_eq!(
            decoded.style.pie_decoration_direction,
            RotationDirection::Ccw
        );
        assert_eq!(decoded.style.pie3d_label_name_max_len, 8);
        assert_eq!(decoded.style.gauge_sections.len(), 1);
        assert_eq!(decoded.style.gauge_axis_shape, GaugeAxisShape::Round);
        assert!(decoded.style.gauge_gradual);
        assert_eq!(decoded.style.gauge_pointer_type, GaugePointerType::Image);
        assert!(decoded.style.gauge_show_percent);
        assert_eq!(decoded.style.heatmap_legend_handle_size, 140.0);
        assert_eq!(decoded.style.color_conditions.len(), 1);
        assert_eq!(decoded.style.color_conditions[0].matched_rows, vec![0, 2]);
        assert!(decoded.style.row_carousel);
        assert_eq!(decoded.style.svg_path_d, "M0 0 L100 0 L100 100 Z");
        assert!(decoded.style.graph_auto_rotation);
        assert!(decoded.style.label_color_mode);
        assert_eq!(decoded.style.bar3d.radius, 6.0);
        assert_eq!(decoded.style.bar3d.shape_mode, 1);
        assert!(decoded.style.bar3d.zero_removal);
        assert!(decoded.is_animated());
    }

    #[test]
    fn decode_chart_preserves_sparse_highlight_vector_indices() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let highlight_series_colors = builder.create_vector(&[0_u32, 0xff00_00ff_u32]);
        let highlight_border_colors = builder.create_vector(&[0_u32, 0x00ff_00ff_u32]);
        let highlight_border_widths =
            builder.create_vector(&[0.0_f32, 3.0_f32, f32::NAN, -2.0_f32]);
        let highlight_text_colors = builder.create_vector(&[0_u32, 0x0000_ffff_u32]);
        let highlight_text_sizes = builder.create_vector(&[f32::INFINITY, 22.0_f32]);
        let highlight_unit_colors = builder.create_vector(&[0_u32, 0x38bd_f8ff_u32]);
        let highlight_unit_sizes = builder.create_vector(&[0.0_f32, 14.0_f32]);

        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                highlight_series_colors: Some(highlight_series_colors),
                highlight_border_colors: Some(highlight_border_colors),
                highlight_border_widths: Some(highlight_border_widths),
                highlight_text_colors: Some(highlight_text_colors),
                highlight_text_sizes: Some(highlight_text_sizes),
                highlight_unit_colors: Some(highlight_unit_colors),
                highlight_unit_sizes: Some(highlight_unit_sizes),
                ..Default::default()
            },
        );
        let chart = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: ChartLayout::Columns,
                style: Some(style),
                ..Default::default()
            },
        );
        wire::finish_chart_snapshot_buffer(&mut builder, chart);
        let decoded = decode_chart(builder.finished_data()).expect("valid sparse highlight chart");
        assert_eq!(
            decoded.style.highlight_series_colors,
            vec![0_u32, 0xff00_00ff_u32]
        );
        assert_eq!(
            decoded.style.highlight_border_colors,
            vec![0_u32, 0x00ff_00ff_u32]
        );
        assert_eq!(
            decoded.style.highlight_border_widths,
            vec![0.0_f32, 3.0_f32, 0.0_f32, 0.0_f32]
        );
        assert_eq!(
            decoded.style.highlight_text_colors,
            vec![0_u32, 0x0000_ffff_u32]
        );
        assert_eq!(decoded.style.highlight_text_sizes, vec![0.0_f32, 22.0_f32]);
        assert_eq!(
            decoded.style.highlight_unit_colors,
            vec![0_u32, 0x38bd_f8ff_u32]
        );
        assert_eq!(decoded.style.highlight_unit_sizes, vec![0.0_f32, 14.0_f32]);
    }

    #[test]
    fn decode_chart_preserves_reference_line_vector_indices() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let ref_values = builder.create_vector(&[f64::NAN, 50.0_f64]);
        let ref_colors = builder.create_vector(&[0xff00_00ff_u32, 0x00ff_00ff_u32]);
        let ref_styles = builder.create_vector(&[1_u8, 2_u8]);
        let n0 = builder.create_string("R0");
        let n1 = builder.create_string("R1");
        let ref_names = builder.create_vector(&[n0, n1]);
        let ref_widths = builder.create_vector(&[0.0_f32, 4.0_f32, f32::NAN, -2.0_f32]);

        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                reference_values: Some(ref_values),
                reference_colors: Some(ref_colors),
                reference_styles: Some(ref_styles),
                reference_line_names: Some(ref_names),
                reference_line_widths: Some(ref_widths),
                ..Default::default()
            },
        );
        let chart = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: ChartLayout::Columns,
                style: Some(style),
                ..Default::default()
            },
        );
        wire::finish_chart_snapshot_buffer(&mut builder, chart);
        let decoded = decode_chart(builder.finished_data()).expect("valid reference line chart");
        assert_eq!(decoded.style.reference_values.len(), 2);
        assert!(decoded.style.reference_values[0].is_nan());
        assert_eq!(decoded.style.reference_values[1], 50.0);
        assert_eq!(
            decoded.style.reference_colors,
            vec![0xff00_00ff_u32, 0x00ff_00ff_u32]
        );
        assert_eq!(decoded.style.reference_styles, vec![1_u8, 2_u8]);
        assert_eq!(decoded.style.reference_line_names, vec!["R0", "R1"]);
        assert_eq!(
            decoded.style.reference_line_widths,
            vec![0.0_f32, 4.0_f32, 0.0_f32, 0.0_f32]
        );
    }
}
