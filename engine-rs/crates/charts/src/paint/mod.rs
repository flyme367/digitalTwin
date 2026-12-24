mod axes;
mod bubble_panel;
mod bubbles;
mod cartesian;
mod category;
mod columns3d;
mod export_button;
mod gantt;
mod legend;
mod racing;
mod radial;
mod special;
mod stream_hover;
mod style;
mod time_bubble;
mod water_custom;
mod zoom;

use rustc_hash::FxHashMap;

use egui::{
    self, Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, TextureId, pos2,
    vec2,
};

use crate::{
    BarShape, Chart, ChartLayout as L, ChartTheme, ColorConditionOp, LegendMarker, LegendPosition,
    PercentDenominatorMode, Row,
};

pub fn draw(
    context: &egui::Context,
    chart: &Chart,
    rect: Rect,
    pointer: Option<Pos2>,
    clicked: bool,
    hidden: &mut u32,
    elapsed: f64,
) {
    let painter = context.layer_painter(egui::LayerId::background());
    draw_with_textures(
        &painter, chart, rect, pointer, clicked, hidden, elapsed, None,
    );
}

/// Draws a chart using image textures already uploaded for the current canvas.
#[allow(clippy::too_many_arguments)]
pub fn draw_with_textures(
    parent: &Painter,
    chart: &Chart,
    rect: Rect,
    pointer: Option<Pos2>,
    clicked: bool,
    hidden: &mut u32,
    elapsed: f64,
    textures: Option<&FxHashMap<String, (TextureId, [f32; 2])>>,
) {
    let mut interaction = ChartInteraction {
        hidden: *hidden,
        // This convenience API does not retain state between calls.
        gauge: radial::GaugeTransition::settled(),
        jade: radial::JadeTransition::settled(),
        ..Default::default()
    };
    draw_interactive(
        parent,
        chart,
        rect,
        ChartPointer {
            position: pointer,
            pressed: clicked,
            origin: pointer,
            held: false,
        },
        &mut interaction,
        ChartTime {
            elapsed,
            unix_seconds: elapsed,
        },
        textures,
    );
    *hidden = interaction.hidden;
}

/// Pointer state in the chart painter's coordinate system.
#[derive(Clone, Copy, Debug, Default)]
pub struct ChartPointer {
    pub position: Option<Pos2>,
    pub pressed: bool,
    pub origin: Option<Pos2>,
    pub held: bool,
}

/// Local animation time and the shared time used by scrolling textures, in seconds.
#[derive(Clone, Copy, Debug)]
pub struct ChartTime {
    pub elapsed: f64,
    pub unix_seconds: f64,
}

/// Last chart datum hit under the pointer during rendering, regardless of tooltip visibility.
#[derive(Clone, Debug, PartialEq)]
pub struct ChartElementHit {
    pub series_index: usize,
    pub data_index: usize,
    pub category: String,
    pub value: f64,
}

/// Interaction state retained across frames for a single chart layer.
#[derive(Clone, Debug, Default)]
pub struct ChartInteraction {
    hidden: u32,
    legend_page: usize,
    zoom: zoom::ZoomState,
    gantt_scroll: gantt::ScrollState,
    heat_selection: special::HeatSelection,
    columns3d: columns3d::Interaction,
    pie3d: radial::Interaction,
    radar_points: radial::RadarPointTransition,
    gauge: radial::GaugeTransition,
    jade: radial::JadeTransition,
    time_bubble_entrance: time_bubble::Entrance,
    time_bubble_tooltip: time_bubble::TooltipTransition,
    bar_highlight: cartesian::BarHighlight,
    bar_pause_clock: category::PauseClock,
    waterfall_legend: cartesian::WaterfallLegendTransition,
    area_legend_transition: cartesian::AreaLegendTransition,
    funnel: special::FunnelTransition,
    bullet: special::BulletTransition,
    cell_highlight: special::CellHighlight,
    pizza_layout_seed: Option<u64>,
    timeline_started_at: Option<f64>,
    entrance_pending: bool,
    racing_play_revision: u32,
    last_hit: Option<ChartElementHit>,
}

impl ChartInteraction {
    /// Returns the most recently hovered chart element, even when tooltips are disabled.
    #[must_use]
    pub fn last_hit(&self) -> Option<&ChartElementHit> {
        self.last_hit.as_ref()
    }

    /// Returns the active legend page index when legend pagination is enabled.
    #[must_use]
    pub fn legend_page(&self) -> usize {
        self.legend_page
    }

    /// Reports whether an interactive chart transition is still in progress.
    #[must_use]
    pub fn is_animating(&self) -> bool {
        self.pie3d.is_animating()
            || self.radar_points.is_animating()
            || self.gauge.is_animating()
            || self.jade.is_animating()
            || self.time_bubble_entrance.is_animating()
            || self.time_bubble_tooltip.is_animating()
            || self.bar_highlight.is_animating()
            || self.waterfall_legend.is_animating()
            || self.area_legend_transition.is_animating()
            || self.funnel.is_animating()
            || self.bullet.is_animating()
            || self.cell_highlight.is_animating()
            || self.entrance_pending
    }

    /// Starts a layer timeline when it first plays or resumes.
    pub fn animation_elapsed(&mut self, chart: &Chart, elapsed: f64) -> f64 {
        let elapsed = if elapsed.is_finite() { elapsed } else { 0.0 };
        if chart.layout == L::RacingBars
            && self.racing_play_revision != chart.style.racing_play_revision
        {
            self.racing_play_revision = chart.style.racing_play_revision;
            self.timeline_started_at = None;
        }
        let continuous_fx = chart.style.row_carousel
            || chart.style.flow_enabled
            || chart.style.bar_texture_animation
            || chart.style.graph_auto_rotation
            || (chart.style.pie_decoration_show && chart.style.pie_decoration_speed > 0.0);
        let entrance = chart.layout == L::Stream;
        if (!chart.style.animate && !continuous_fx && !entrance)
            || (!continuous_fx
                && !entrance
                && chart.layout != L::PathAnimation
                && chart.layout != L::Sunburst
                && chart.layout != L::Sankey
                && chart.layout != L::RacingBars
                && chart.style.category_options.is_none())
        {
            self.timeline_started_at = None;
            return elapsed;
        }
        (elapsed - *self.timeline_started_at.get_or_insert(elapsed)).max(0.0)
    }
}

/// Reports whether a press should operate a chart navigator instead of the board.
#[must_use]
pub fn navigator_hit(chart: &Chart, rect: Rect, point: Pos2) -> bool {
    let s = &chart.style;
    let scale = chart_scale(chart, rect);
    if zoom::category_track(chart, rect, scale)
        .is_some_and(|track| zoom::hit(track, scale, s.zoom_handle_size, point))
    {
        return true;
    }
    let rect = chart_content_rect(chart, rect, scale);
    match chart.layout {
        L::Rain if !s.rain_bars_mode && !chart.rows.is_empty() => zoom::track(rect, s, scale)
            .is_some_and(|track| zoom::hit(track, scale, s.zoom_handle_size, point)),
        L::Gantt => gantt::navigator_hit(chart, rect, scale, point),
        L::Heat if s.legend => special::heat_legend_hit(chart, rect, scale, point),
        L::Columns3d | L::StackedColumns3d => rect.contains(point),
        _ => false,
    }
}

fn chart_scale(chart: &Chart, rect: Rect) -> f32 {
    (rect.width() / chart.style.ref_width)
        .min(rect.height() / chart.style.ref_height)
        .clamp(0.02, 8.0)
}

fn chart_content_rect(chart: &Chart, rect: Rect, scale: f32) -> Rect {
    if chart.layout == L::Waffle && chart.style.waffle_auto_grid {
        return rect;
    }
    if chart.layout == L::PathAnimation && chart.style.path_svg_viewbox {
        return style::inset(
            rect,
            chart.style.padding.map(|edge| edge.unwrap_or(0.0) * scale),
        );
    }
    if chart.layout == L::Heat && chart.style.heatmap_smooth {
        return rect;
    }
    if matches!(
        chart.layout,
        L::PathAnimation
            | L::Pizza
            | L::BoxPlot
            | L::Rain
            | L::Pictorial
            | L::Scatter
            | L::RacingBars
            | L::Bubbles
            | L::ConnectedBubbles
            | L::Pie
            | L::Donut
            | L::Rose
            | L::RoseDonut
            | L::Pie3d
            | L::Donut3d
            | L::Rose3d
            | L::RoseDonut3d
            | L::Funnel
            | L::CompareFunnel
            | L::SymmetricFunnel
            | L::Heat
            | L::Calendar
            | L::Waffle
            | L::Treemap
            | L::RadialHeat
            | L::ColorBlocks
            | L::Columns3d
            | L::StackedColumns3d
    ) || chart.style.stream_gradient_demo
        || chart.dual_axis().is_some()
        || matches!(
            chart.layout,
            L::Line | L::Area | L::StackedArea | L::RangeArea
        ) && chart.style.category_options.is_some()
    {
        // The reference widgets leave room for the chart body inside the layer.
        rect.shrink2(vec2(
            (14.0 * scale).min(rect.width() * 0.125),
            (12.0 * scale).min(rect.height() * 0.125),
        ))
    } else {
        rect
    }
}

/// Draws a chart with persistent legend and navigator interaction state.
pub fn draw_interactive(
    parent: &Painter,
    chart: &Chart,
    rect: Rect,
    input: ChartPointer,
    interaction: &mut ChartInteraction,
    time: ChartTime,
    textures: Option<&FxHashMap<String, (TextureId, [f32; 2])>>,
) {
    interaction.last_hit = None;
    if !rect.is_positive() || !parent.clip_rect().intersects(rect) {
        return;
    }
    let painter = parent.with_clip_rect(parent.clip_rect().intersect(rect));
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let marked = crate::compositing::begin_chart(&painter);
    draw_chart(&painter, chart, rect, input, interaction, time, textures);
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    if marked {
        crate::compositing::end_chart(&painter);
    }
}

fn draw_chart(
    painter: &Painter,
    chart: &Chart,
    rect: Rect,
    input: ChartPointer,
    interaction: &mut ChartInteraction,
    time: ChartTime,
    textures: Option<&FxHashMap<String, (TextureId, [f32; 2])>>,
) {
    let options = &chart.style;
    let scale = chart_scale(chart, rect);
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let show_export = options.stream_gradient_demo && !crate::compositing::export_white(painter);
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let show_export = false;
    let content = chart_content_rect(chart, rect, scale);
    let font = (options.font * scale).max(1.0);
    let foreground = style::color_or(
        options.foreground,
        if options.theme == ChartTheme::Light {
            Color32::from_rgb(31, 41, 55)
        } else {
            Color32::LIGHT_GRAY
        },
    );
    let safe_elapsed = if time.elapsed.is_finite() {
        time.elapsed
    } else {
        0.0
    };
    let safe_unix_seconds = if time.unix_seconds.is_finite() {
        time.unix_seconds
    } else {
        0.0
    };
    let pizza_layout_seed = if chart.layout == L::Pizza {
        *interaction
            .pizza_layout_seed
            .get_or_insert_with(|| safe_unix_seconds.to_bits())
    } else {
        0
    };
    let mut view = View {
        chart,
        painter: painter.clone(),
        rect: content,
        plot: style::inset(
            content,
            options.padding.map(|edge| edge.unwrap_or(6.0) * scale),
        ),
        scale,
        font,
        foreground,
        pointer: input
            .position
            .filter(|position| painter.clip_rect().contains(*position)),
        input,
        hit: None,
        tooltip_anchor: None,
        tooltip_icon_color: None,
        last_hit: None,
        hovered_legend_series: None,
        hidden: interaction.hidden,
        legend_page: interaction.legend_page,
        zoom: interaction.zoom,
        zoom_rows: None,
        gantt_scroll: interaction.gantt_scroll,
        heat_selection: interaction.heat_selection,
        elapsed: safe_elapsed,
        unix_seconds: safe_unix_seconds,
        textures,
        bar_texture: textures
            .and_then(|textures| textures.get(&chart.style.bar_texture_key))
            .map(|&(tex_id, _)| tex_id),
    };
    if chart.style.background != 0 {
        view.painter
            .rect_filled(rect, 0, color(chart.style.background));
    }
    if let Some(track) = zoom::category_track(chart, rect, scale) {
        let (rows, bottom) = zoom::draw(&mut view, track, chart.rows.len());
        view.zoom_rows = Some(rows);
        let trimmed = (view.rect.bottom() - bottom).max(0.0);
        view.rect.max.y -= trimmed;
        view.plot.max.y -= trimmed;
        view.painter = view.painter.with_clip_rect(view.rect);
    } else if chart.layout != L::Rain {
        view.zoom = zoom::ZoomState::default();
    }
    bubble_panel::draw(&mut view);
    if !matches!(chart.layout, L::Bars | L::Waterfall) {
        interaction.bar_pause_clock = category::PauseClock::default();
    }
    if chart.rows.is_empty() && !(chart.layout == L::PathAnimation && options.path_svg_viewbox) {
        interaction.bar_pause_clock = category::PauseClock::default();
        interaction.waterfall_legend = cartesian::WaterfallLegendTransition::default();
        interaction.radar_points = radial::RadarPointTransition::default();
        interaction.gauge = radial::GaugeTransition::default();
        interaction.jade = radial::JadeTransition::default();
        interaction.bullet = special::BulletTransition::default();
        interaction.time_bubble_entrance = time_bubble::Entrance::default();
        interaction.time_bubble_tooltip = time_bubble::TooltipTransition::default();
        view.text(view.rect.center(), Align2::CENTER_CENTER, "暂无数据");
        return;
    }
    if chart.layout != L::Gauge {
        interaction.gauge = radial::GaugeTransition::default();
    }
    if chart.layout != L::Jade {
        interaction.jade = radial::JadeTransition::default();
    }
    if chart.layout != L::Bullet {
        interaction.bullet = special::BulletTransition::default();
    }
    let animated_legend = matches!(chart.layout, L::Area | L::StackedArea)
        && !chart.style.stream_gradient_demo
        || chart.layout == L::Line && !chart.style.right_axis;
    if !animated_legend || chart.style.category_options.is_none() {
        interaction.area_legend_transition = cartesian::AreaLegendTransition::default();
    }
    if chart.style.legend
        && !matches!(
            chart.layout,
            L::Heat | L::Calendar | L::RadialHeat | L::ColorBlocks
        )
    {
        let mut legend_area = if chart.style.grouped_column_layout {
            view.rect.translate(vec2(0.0, -5.0 * scale))
        } else if chart.layout == L::Path {
            view.rect.shrink2(vec2(14.0 * scale, 0.0))
        } else if chart.layout == L::Pictorial {
            view.rect.translate(vec2(9.0 * scale, -16.0 * scale))
        } else if chart.layout == L::Stream {
            view.rect.translate(vec2(0.0, -6.0 * scale))
        } else if chart.layout == L::Line && chart.style.legend_marker == LegendMarker::Circle
            || (legend::filled_area_legend(&view)
                || legend::stacked_area(&view)
                || legend::outlined_legend(&view))
                && options.legend_position == LegendPosition::TopRight
        {
            view.rect
                .expand2(vec2(14.0 * scale, 0.0))
                .translate(vec2(0.0, -15.0 * scale))
        } else if chart.layout == L::Waffle && options.waffle_auto_grid {
            let offset = if legend::is_vertical(options.legend_position) {
                0.0
            } else if legend::is_bottom(options.legend_position) {
                6.0
            } else {
                -3.0
            };
            view.rect.translate(vec2(0.0, offset * scale))
        } else if chart.style.stream_gradient_demo
            || matches!(
                chart.layout,
                L::Waffle
                    | L::Scatter
                    | L::Bubbles
                    | L::ConnectedBubbles
                    | L::Line
                    | L::Area
                    | L::RangeArea
                    | L::StackedArea
            )
        {
            view.rect.translate(vec2(0.0, -15.0 * scale))
        } else {
            view.rect
        };
        if chart.style.stream_gradient_demo {
            let title = cartesian::gradient_demo_title_rect(&view);
            if legend::is_top(options.legend_position) {
                legend_area.max.x = legend_area
                    .max
                    .x
                    .min(export_button::bounds(rect, scale).left() - 4.0 * scale);
                let left = title.right() + 4.0 * scale;
                if legend_area.right() - left >= 80.0 * scale {
                    legend_area.min.x = legend_area.min.x.max(left);
                } else {
                    legend_area.min.y = legend_area.min.y.max(title.bottom() + 4.0 * scale);
                }
            } else if legend::is_vertical(options.legend_position) {
                legend_area.min.y = legend_area.min.y.max(title.bottom() + 4.0 * scale);
            }
        }
        legend::draw(&mut view, input.pressed, legend_area);
        interaction.hidden = view.hidden;
        interaction.legend_page = view.legend_page;
    }
    let waterfall_reveal = if chart.layout == L::Waterfall {
        interaction
            .waterfall_legend
            .advance(view.active(0), view.unix_seconds)
    } else {
        interaction.waterfall_legend = cartesian::WaterfallLegendTransition::default();
        1.0
    };
    if !view.plot.is_positive() {
        return;
    }
    match chart.layout {
        L::Rain if !options.rain_bars_mode => cartesian::rain_relation(&mut view),
        L::RacingBars => racing::draw(&mut view),
        L::Columns3d | L::StackedColumns3d => {
            columns3d::draw(&mut view, &mut interaction.columns3d)
        }
        L::Columns
        | L::StackedColumns
        | L::PercentColumns
        | L::RangeColumns
        | L::Waterfall
        | L::Histogram
        | L::BarBubbles
        | L::Bars
        | L::StackedBars
        | L::PercentBars
        | L::RangeBars
        | L::HorizontalBubbles
        | L::DualColumns
        | L::DualStacked
        | L::Rain
        | L::Pictorial => cartesian::bars(
            &mut view,
            &mut interaction.bar_highlight,
            &mut interaction.bar_pause_clock,
            waterfall_reveal,
        ),
        L::Line | L::Area | L::StackedArea | L::RangeArea | L::Stream => {
            cartesian::lines(&mut view, &mut interaction.area_legend_transition)
        }
        L::PathAnimation => cartesian::path_animation(&mut view),
        L::Path => cartesian::path(&mut view),
        L::Bubbles if options.bubble_time_calendar => {
            let progress = interaction.time_bubble_entrance.advance(&view);
            time_bubble::draw(&mut view, progress);
        }
        L::Scatter | L::Bubbles | L::ConnectedBubbles => {
            interaction.time_bubble_entrance = time_bubble::Entrance::default();
            cartesian::points(&mut view);
        }
        L::Pie
        | L::Donut
        | L::Rose
        | L::RoseDonut
        | L::Pie3d
        | L::Donut3d
        | L::Rose3d
        | L::RoseDonut3d => radial::slices(&mut view, &mut interaction.pie3d),
        L::RadialBars => radial::polar_columns(&mut view),
        L::Pizza => radial::pizza(&mut view, pizza_layout_seed),
        L::Sunburst => radial::draw_sunburst(&mut view),
        L::Radar => radial::radar(&mut view, &mut interaction.radar_points),
        L::Gauge | L::Waterball => radial::meters(&mut view, &mut interaction.gauge),
        L::Jade => radial::jade(&mut view, &mut interaction.jade),
        L::Bullet => special::bullet(&mut view, &mut interaction.bullet),
        L::Funnel | L::CompareFunnel | L::SymmetricFunnel => {
            special::funnel(&mut view, &mut interaction.funnel)
        }
        L::Treemap => special::treemap(&mut view, &mut interaction.cell_highlight),
        L::RadialHeat | L::ColorBlocks => {
            special::color_blocks(&mut view, &mut interaction.cell_highlight)
        }
        L::Progress | L::Heat | L::Calendar | L::Waffle | L::Sankey | L::Gantt | L::BoxPlot => {
            special::draw(&mut view)
        }
        _ => {}
    }
    if chart.layout == L::Bubbles && options.bubble_time_calendar {
        time_bubble::tooltip(&view, rect, &mut interaction.time_bubble_tooltip);
    } else {
        interaction.time_bubble_entrance = time_bubble::Entrance::default();
        interaction.time_bubble_tooltip = time_bubble::TooltipTransition::default();
        view.tooltip();
    }
    interaction.zoom = view.zoom;
    interaction.gantt_scroll = view.gantt_scroll;
    interaction.heat_selection = view.heat_selection;
    interaction.last_hit = view.last_hit;
    interaction.entrance_pending = chart.layout == L::Stream && safe_elapsed < 1.0;
    if show_export {
        let clicked = export_button::draw(painter, rect, scale, input);
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if clicked {
            crate::export::request(
                chart,
                interaction,
                painter,
                ChartTime {
                    elapsed: safe_elapsed,
                    unix_seconds: safe_unix_seconds,
                },
            );
        }
        #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
        let _ = clicked;
    }
}

struct View<'a> {
    chart: &'a Chart,
    painter: Painter,
    rect: Rect,
    plot: Rect,
    scale: f32,
    font: f32,
    foreground: Color32,
    pointer: Option<Pos2>,
    input: ChartPointer,
    hit: Option<String>,
    tooltip_anchor: Option<Pos2>,
    tooltip_icon_color: Option<Color32>,
    last_hit: Option<ChartElementHit>,
    hovered_legend_series: Option<usize>,
    hidden: u32,
    legend_page: usize,
    zoom: zoom::ZoomState,
    zoom_rows: Option<std::ops::Range<usize>>,
    gantt_scroll: gantt::ScrollState,
    heat_selection: special::HeatSelection,
    elapsed: f64,
    unix_seconds: f64,
    textures: Option<&'a FxHashMap<String, (TextureId, [f32; 2])>>,
    bar_texture: Option<TextureId>,
}

impl View<'_> {
    fn text(&self, point: Pos2, align: Align2, text: &str) {
        self.painter.text(
            point,
            align,
            text,
            FontId::proportional(self.font),
            self.foreground,
        );
    }

    fn value(&self, value: f64) -> String {
        let options = &self.chart.style;
        let mut formatted = style::number(value, options.precision, options.label_pad_zeros);
        formatted.push_str(&options.unit);
        formatted
    }

    fn row_count(&self) -> usize {
        self.chart
            .rows
            .len()
            .min(self.chart.style.visible_categories.unwrap_or(usize::MAX))
    }

    fn is_light(&self) -> bool {
        self.chart.style.theme == ChartTheme::Light
    }

    pub(super) fn backdrop_is_light(&self) -> bool {
        self.chart
            .style
            .ext()
            .backdrop_is_light
            .unwrap_or_else(|| self.is_light())
    }

    fn theme_ink(&self) -> Color32 {
        if self.is_light() {
            Color32::from_rgb(31, 41, 55)
        } else {
            Color32::from_rgb(230, 236, 245)
        }
    }

    fn theme_muted_ink(&self) -> Color32 {
        if self.is_light() {
            Color32::from_rgba_unmultiplied(75, 85, 99, 210)
        } else {
            Color32::from_rgba_unmultiplied(171, 185, 202, 210)
        }
    }

    fn theme_grid(&self) -> Color32 {
        if self.is_light() {
            Color32::from_rgba_unmultiplied(15, 23, 42, 34)
        } else {
            Color32::from_rgba_unmultiplied(159, 177, 198, 59)
        }
    }

    fn theme_tooltip_colors(&self) -> (Color32, Color32) {
        let style = &self.chart.style;
        let ink = style::color_or(
            style.tooltip_foreground,
            if self.is_light() {
                Color32::from_rgb(31, 41, 55)
            } else {
                Color32::WHITE
            },
        );
        let fill = style::color_or(
            style.tooltip_background,
            if self.is_light() {
                Color32::from_rgba_unmultiplied(255, 255, 255, 244)
            } else {
                Color32::from_rgba_unmultiplied(20, 31, 48, 242)
            },
        );
        (ink, fill)
    }

    fn theme_focus_stroke(&self) -> Color32 {
        if self.is_light() {
            Color32::from_rgb(15, 23, 42)
        } else {
            Color32::WHITE
        }
    }

    fn theme_surface_bg(&self) -> Color32 {
        if self.is_light() {
            Color32::from_rgb(248, 250, 252)
        } else {
            Color32::from_rgb(18, 24, 34)
        }
    }

    fn label(&self, at: Pos2, align: Align2, row: &Row, value: f64) {
        self.label_with_style(at, align, row, value, false, 0);
    }

    fn label_with_style(
        &self,
        at: Pos2,
        align: Align2,
        row: &Row,
        value: f64,
        highlighted: bool,
        series: usize,
    ) {
        self.label_with_style_and_value(at, align, row, value, None, highlighted, series);
    }

    #[allow(clippy::too_many_arguments)]
    fn label_with_style_and_value(
        &self,
        at: Pos2,
        align: Align2,
        row: &Row,
        value: f64,
        formatted_value_override: Option<&str>,
        highlighted: bool,
        series: usize,
    ) {
        self.label_with_style_and_value_colored(
            at,
            align,
            row,
            value,
            formatted_value_override,
            highlighted,
            series,
            None,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn label_with_style_and_value_colored(
        &self,
        at: Pos2,
        align: Align2,
        row: &Row,
        value: f64,
        formatted_value_override: Option<&str>,
        highlighted: bool,
        series: usize,
        label_color_override: Option<Color32>,
    ) {
        let options = &self.chart.style;
        if !options.labels || (options.hide_zero_labels && value == 0.0) {
            return;
        }
        let base_size = if highlighted {
            options
                .highlight_text_sizes
                .get(series)
                .copied()
                .filter(|s| *s > 0.0)
                .unwrap_or(options.label_font_size)
        } else {
            options.label_font_size
        };
        let font = style::label_font(
            &self.painter,
            (base_size * self.scale).max(1.0),
            options.label_font,
        );
        let default_color = if options.label_color_mode {
            label_color_override.unwrap_or_else(|| self.series_color(series))
        } else {
            style::color_or(options.label_color, self.foreground)
        };
        let base_color = if highlighted {
            options
                .highlight_text_colors
                .get(series)
                .copied()
                .filter(|c| *c != 0)
                .map(color)
                .unwrap_or(default_color)
        } else {
            default_color
        };
        let unit = options.unit.trim();
        let has_unit =
            formatted_value_override.is_none() && options.label_show_value && !unit.is_empty();
        let unit_color_override = if highlighted {
            options
                .highlight_unit_colors
                .get(series)
                .copied()
                .filter(|c| *c != 0)
                .map(color)
                .or_else(|| {
                    (options.label_unit_color != 0).then(|| color(options.label_unit_color))
                })
        } else {
            (options.label_unit_color != 0).then(|| color(options.label_unit_color))
        };
        let ext = options.ext();
        let unit_size_override = if highlighted {
            options
                .highlight_unit_sizes
                .get(series)
                .copied()
                .filter(|s| *s > 0.0)
                .or_else(|| (ext.label_unit_size > 0.0).then_some(ext.label_unit_size))
        } else {
            (ext.label_unit_size > 0.0).then_some(ext.label_unit_size)
        };
        let unit_font_choice =
            if ext.label_unit_font != crate::chart_generated::ChartFont::Proportional {
                ext.label_unit_font
            } else {
                options.label_font
            };
        let pos = at
            + vec2(
                options.label_offset_x * self.scale,
                options.label_offset_y * self.scale,
            );
        let label_shadow = style::TextShadow::from_packed(
            options.label_shadow_color,
            options.label_shadow_blur,
            options.label_shadow_offset_x,
            options.label_shadow_offset_y,
            self.scale,
        );
        let angle = options.label_tilt.to_radians();
        if has_unit
            && (unit_color_override.is_some()
                || unit_size_override.is_some()
                || unit_font_choice != options.label_font)
        {
            if !options.label_show_name && !options.label_show_value {
                return;
            }
            let mut prefix = String::with_capacity(40);
            if options.label_show_name {
                push_short(&mut prefix, &row.label, 24);
                if options.label_show_value {
                    prefix.push_str(if options.label_multiline { "\n" } else { "  " });
                }
            }
            if options.label_show_value {
                style::push_number(
                    &mut prefix,
                    value,
                    options.precision,
                    options.label_pad_zeros,
                );
            }
            let mut job = egui::text::LayoutJob::default();
            job.append(
                &prefix,
                0.0,
                style::decorated_text_format(font.clone(), base_color, ext.label_decorations),
            );
            let unit_font = style::label_font(
                &self.painter,
                (unit_size_override.unwrap_or(base_size) * self.scale).max(1.0),
                unit_font_choice,
            );
            job.append(
                unit,
                0.0,
                style::decorated_text_format(
                    unit_font,
                    unit_color_override.unwrap_or(base_color),
                    ext.label_unit_decorations,
                ),
            );
            let galley = self.painter.layout_job(job);
            let origin = align.anchor_size(pos, galley.size()).min;
            style::paint_galley_with_shadow(
                &self.painter,
                origin,
                galley.clone(),
                base_color,
                None,
                label_shadow,
                angle,
                align,
            );
            if ((ext.label_decorations | ext.label_unit_decorations) & 1) != 0 {
                style::paint_galley_with_shadow(
                    &self.painter,
                    origin + vec2(0.45 * self.scale, 0.0),
                    galley,
                    base_color,
                    None,
                    None,
                    angle,
                    align,
                );
            }
            return;
        }
        if !options.label_show_name && !options.label_show_value {
            return;
        }
        if options.label_show_name && !options.label_show_value {
            let only_name = short_cow(&row.label, 24);
            style::text_decorated_with_shadow(
                &self.painter,
                pos,
                align,
                &only_name,
                font,
                base_color,
                angle,
                ext.label_decorations,
                None,
                label_shadow,
                self.scale,
            );
            return;
        }
        if !options.label_show_name
            && let Some(override_str) = formatted_value_override
        {
            style::text_decorated_with_shadow(
                &self.painter,
                pos,
                align,
                override_str,
                font,
                base_color,
                angle,
                ext.label_decorations,
                None,
                label_shadow,
                self.scale,
            );
            return;
        }
        let mut label_buf = String::with_capacity(48);
        if options.label_show_name {
            push_short(&mut label_buf, &row.label, 24);
            label_buf.push_str(if options.label_multiline { "\n" } else { "  " });
        }
        if let Some(override_str) = formatted_value_override {
            label_buf.push_str(override_str);
        } else {
            style::push_number(
                &mut label_buf,
                value,
                options.precision,
                options.label_pad_zeros,
            );
            label_buf.push_str(&options.unit);
        }
        style::text_decorated_with_shadow(
            &self.painter,
            pos,
            align,
            &label_buf,
            font,
            base_color,
            angle,
            ext.label_decorations,
            None,
            label_shadow,
            self.scale,
        );
    }

    fn series(&self) -> usize {
        self.chart.series.len().max(1)
    }

    fn active(&self, index: usize) -> bool {
        1_u32
            .checked_shl(index as u32)
            .is_none_or(|bit| self.hidden & bit == 0)
    }

    fn palette(&self, index: usize) -> Color32 {
        const DEFAULT: [u32; 8] = [
            0x38a2f4ff, 0x42d3c1ff, 0xffb653ff, 0x9b79f2ff, 0xf180a7ff, 0x71b65cff, 0x417bddff,
            0xe4815cff,
        ];
        let palette = if self.chart.palette.is_empty() {
            &DEFAULT[..]
        } else {
            &self.chart.palette
        };
        color(palette[index % palette.len()])
    }

    fn series_color(&self, series: usize) -> Color32 {
        // 山海鲸高亮：图例悬停时用该系列的高亮颜色（高亮颜色 分组存储）。
        if self.hovered_legend_series == Some(series)
            && let Some(highlight) = self
                .chart
                .style
                .highlight_series_colors
                .get(series)
                .copied()
                .filter(|packed| *packed != 0)
        {
            return color(highlight);
        }
        self.chart
            .series
            .get(series)
            .filter(|s| s.color != 0)
            .map_or_else(|| self.palette(series), |s| color(s.color))
    }

    fn row_color(&self, row: &Row, index: usize) -> Color32 {
        if row.color == 0 {
            self.palette(index)
        } else {
            color(row.color)
        }
    }

    fn waterfall_total_color(&self) -> Color32 {
        style::color_or(self.chart.style.waterfall_total_color, color(0x47c5_eeff))
    }

    fn evaluate_color_condition(
        &self,
        row_index: usize,
        series_index: usize,
        value: f64,
    ) -> (Option<Color32>, Option<Color32>) {
        for rule in &self.chart.style.color_conditions {
            if rule.series >= 0 && rule.series as usize != series_index {
                continue;
            }
            let matched = if !rule.matched_rows.is_empty() {
                rule.matched_rows.contains(&row_index)
            } else {
                match rule.op {
                    ColorConditionOp::Eq => (value - rule.value).abs() <= 1.0e-6,
                    ColorConditionOp::Ne => (value - rule.value).abs() > 1.0e-6,
                    ColorConditionOp::Gt => value > rule.value,
                    ColorConditionOp::Gte => value >= rule.value,
                    ColorConditionOp::Lt => value < rule.value,
                    ColorConditionOp::Lte => value <= rule.value,
                    ColorConditionOp::Between => {
                        let lo = rule.value.min(rule.max_value);
                        let hi = rule.value.max(rule.max_value);
                        value >= lo && value <= hi
                    }
                    _ => false,
                }
            };
            if matched && (rule.color != 0 || rule.border_color != 0) {
                return (
                    (rule.color != 0).then(|| color(rule.color)),
                    (rule.border_color != 0).then(|| color(rule.border_color)),
                );
            }
        }
        (None, None)
    }

    fn hit(&mut self, rect: Rect, row: &Row, series: usize, value: f64) {
        let data_index = self
            .chart
            .rows
            .iter()
            .position(|candidate| std::ptr::eq(candidate, row))
            .unwrap_or(0);
        self.hit_datum(rect, data_index, row, series, value);
    }

    fn hit_datum(&mut self, rect: Rect, data_index: usize, row: &Row, series: usize, value: f64) {
        if !self.pointer.is_some_and(|pointer| rect.contains(pointer)) {
            return;
        }
        self.tooltip_anchor = None;
        self.tooltip_icon_color = None;
        self.last_hit = Some(ChartElementHit {
            series_index: series,
            data_index: row
                .source_indices
                .get(series)
                .copied()
                .flatten()
                .unwrap_or(data_index),
            category: row.label.clone(),
            value,
        });
        if !self.chart.style.tooltip {
            return;
        }
        let name = self
            .chart
            .series
            .get(series)
            .map(|data| data.label.as_str())
            .unwrap_or("");
        let value = if matches!(self.chart.layout, L::RadialHeat | L::ColorBlocks)
            && let Some(tooltip) = self.chart.style.category_options.as_ref()
        {
            special::special_tooltip_number(value, tooltip, &self.chart.style)
        } else {
            self.value(value)
        };
        if self.chart.layout == L::Bullet {
            let tint = if series == 0 {
                self.chart.style.bullet_actual_color
            } else {
                self.chart.style.bullet_target_color
            };
            self.tooltip_icon_color = Some(style::color_or(tint, self.series_color(series)));
            self.hit = Some(format!("{}：{value}", short(name, 38)));
            return;
        }
        if self.chart.style.bubble_time_calendar {
            self.hit = Some(format!("{}：{value}", short(&row.label, 38)));
            return;
        }
        if matches!(
            self.chart.layout,
            L::Scatter | L::Bubbles | L::ConnectedBubbles
        ) {
            if self.chart.layout == L::Scatter
                && self
                    .chart
                    .style
                    .category_options
                    .as_ref()
                    .is_none_or(|options| options.tooltip_icon)
            {
                self.tooltip_icon_color = Some(self.series_color(series));
            }
            let field = &self.chart.style.tooltip_field_names[2];
            let name = if field.is_empty() { "数值" } else { field };
            self.hit = Some(format!("{name}：{value}"));
            return;
        }
        if self.chart.layout == L::Heat && self.chart.style.heatmap_smooth {
            self.hit = Some(format!("{}: {value}", short(&row.column, 38)));
            return;
        }
        if matches!(
            self.chart.layout,
            L::Heat | L::RadialHeat | L::ColorBlocks | L::Calendar
        ) {
            let names = &self.chart.style.tooltip_field_names;
            let field = |index: usize, fallback: &'static str| {
                if names[index].is_empty() {
                    fallback
                } else {
                    names[index].as_str()
                }
            };
            let mut lines = Vec::with_capacity(3);
            let field_value = |value: &str| {
                let value = short(value, 38);
                if matches!(self.chart.layout, L::RadialHeat | L::ColorBlocks)
                    && self
                        .chart
                        .style
                        .category_options
                        .as_ref()
                        .is_some_and(|options| options.tooltip_comma)
                    && value.parse::<f64>().is_ok_and(f64::is_finite)
                {
                    axes::group_axis_digits(value)
                } else {
                    value
                }
            };
            if !row.column.is_empty() && self.chart.layout != L::Calendar {
                lines.push(format!(
                    "{}：{}",
                    field(0, "分类"),
                    field_value(&row.column)
                ));
            }
            if !row.label.is_empty() {
                lines.push(format!("{}：{}", field(1, "名称"), field_value(&row.label)));
            }
            lines.push(format!("{}：{value}", field(2, "数值")));
            self.hit = Some(lines.join("\n"));
            return;
        }
        self.hit = Some(
            match (row.label.is_empty(), self.series() <= 1 || name.is_empty()) {
                (true, true) => value,
                (false, true) => format!("{}  {value}", short(&row.label, 38)),
                (true, false) => format!("{}  {value}", short(name, 38)),
                (false, false) => {
                    format!("{}\n{}  {value}", short(&row.label, 38), short(name, 38))
                }
            },
        );
    }

    fn auto_point_tooltip(&mut self, position: Pos2, value: f64) {
        if !self.chart.style.tooltip || self.last_hit.is_some() {
            return;
        }
        let field = &self.chart.style.tooltip_field_names[2];
        let name = if field.is_empty() { "数值" } else { field };
        self.hit = Some(format!("{name}：{}", self.value(value)));
        self.tooltip_anchor = Some(position);
    }

    fn tooltip(&self) {
        let (Some(pointer), Some(label)) =
            (self.tooltip_anchor.or(self.pointer), self.hit.as_ref())
        else {
            return;
        };
        let (ink, fill) = self.theme_tooltip_colors();
        let field_tooltip = matches!(
            self.chart.layout,
            L::Heat
                | L::Pizza
                | L::Sunburst
                | L::Bullet
                | L::Sankey
                | L::RadialHeat
                | L::ColorBlocks
                | L::Calendar
                | L::Scatter
                | L::Bubbles
                | L::ConnectedBubbles
        );
        let color_blocks = matches!(self.chart.layout, L::RadialHeat | L::ColorBlocks);
        let (galley, padding, radius, offset) = if field_tooltip {
            let options = &self.chart.style;
            let separator = if self.chart.layout == L::Heat && options.heatmap_smooth {
                ":"
            } else {
                "："
            };
            let mut job = egui::text::LayoutJob::default();
            let name_font =
                FontId::proportional((options.tooltip_field_name_size * self.scale).max(1.0));
            let value_font =
                FontId::proportional((options.tooltip_field_value_size * self.scale).max(1.0));
            let name_color = style::color_or(options.tooltip_field_name_color, ink);
            let format = |font: FontId, color: Color32| {
                let mut format = egui::TextFormat::simple(font, color);
                if color_blocks {
                    format.line_height = Some(name_font.size.max(value_font.size) * 1.5);
                }
                format
            };
            if self.chart.layout == L::Pizza
                && let Some(title_options) = options.category_options.as_ref()
                && title_options.tooltip_title
                && let Some((title, _)) = label.rsplit_once(separator)
            {
                let title_font =
                    FontId::proportional((title_options.tooltip_title_size * self.scale).max(1.0));
                let title_color = style::color_or(title_options.tooltip_title_color, ink);
                job.append(
                    title,
                    0.0,
                    egui::TextFormat::simple(title_font.clone(), title_color),
                );
                job.append("\n", 0.0, egui::TextFormat::simple(title_font, title_color));
            }
            if let Some(icon_color) = self.tooltip_icon_color {
                job.append(
                    "● ",
                    0.0,
                    egui::TextFormat::simple(
                        FontId::proportional((name_font.size * 0.6).max(1.0)),
                        icon_color,
                    ),
                );
            }
            let ext = options.ext();
            let mut scratch = String::with_capacity(48);
            for (index, line) in label.lines().enumerate() {
                if index > 0 {
                    job.append("\n", 0.0, format(name_font.clone(), name_color));
                }
                if let Some((name, value)) = line.split_once(separator) {
                    scratch.clear();
                    scratch.push_str(name);
                    scratch.push_str(separator);
                    job.append(&scratch, 0.0, format(name_font.clone(), name_color));
                    job.append(
                        value,
                        if color_blocks { 4.5 * self.scale } else { 0.0 },
                        format(value_font.clone(), ink),
                    );
                    if ext.tooltip_show_unit && !ext.tooltip_unit.is_empty() {
                        let unit_font =
                            FontId::proportional((ext.tooltip_unit_size * self.scale).max(1.0));
                        let unit_color = style::color_or(ext.tooltip_unit_color, name_color);
                        scratch.clear();
                        scratch.push(' ');
                        scratch.push_str(&ext.tooltip_unit);
                        job.append(&scratch, 0.0, format(unit_font, unit_color));
                    }
                } else {
                    job.append(line, 0.0, format(value_font.clone(), ink));
                    if ext.tooltip_show_unit && !ext.tooltip_unit.is_empty() {
                        let unit_font =
                            FontId::proportional((ext.tooltip_unit_size * self.scale).max(1.0));
                        let unit_color = style::color_or(ext.tooltip_unit_color, name_color);
                        scratch.clear();
                        scratch.push(' ');
                        scratch.push_str(&ext.tooltip_unit);
                        job.append(&scratch, 0.0, format(unit_font, unit_color));
                    }
                }
            }
            (
                self.painter.layout_job(job),
                vec2(
                    options.tooltip_box_padding[0],
                    options.tooltip_box_padding[1],
                ) * self.scale,
                options.tooltip_box_radius * self.scale,
                vec2(if color_blocks { 20.0 } else { 18.0 }, 20.0) * self.scale,
            )
        } else {
            let ext = self.chart.style.ext();
            let font = FontId::proportional((self.font + 1.0).clamp(10.0, 15.0));
            let galley = if ext.tooltip_show_unit && !ext.tooltip_unit.is_empty() {
                let mut job = egui::text::LayoutJob::default();
                job.append(label, 0.0, egui::TextFormat::simple(font, ink));
                let unit_font = FontId::proportional((ext.tooltip_unit_size * self.scale).max(1.0));
                let unit_color = style::color_or(ext.tooltip_unit_color, ink);
                let mut unit_buf = String::with_capacity(1 + ext.tooltip_unit.len());
                unit_buf.push(' ');
                unit_buf.push_str(&ext.tooltip_unit);
                job.append(
                    &unit_buf,
                    0.0,
                    egui::TextFormat::simple(unit_font, unit_color),
                );
                self.painter.layout_job(job)
            } else {
                self.painter.layout_no_wrap(label.clone(), font, ink)
            };
            (galley, vec2(8.0, 5.0), 5.0, vec2(12.0, 14.0))
        };
        let size = galley.size() + padding * 2.0;
        let origin = if self.chart.style.ext().tooltip_position_center {
            (pointer - size * 0.5).clamp(self.rect.min, (self.rect.max - size).max(self.rect.min))
        } else {
            let mut preferred = pointer + offset;
            if color_blocks {
                if preferred.x + size.x > self.rect.right() {
                    preferred.x = pointer.x - offset.x - size.x;
                }
                if preferred.y + size.y > self.rect.bottom() {
                    preferred.y = pointer.y - offset.y - size.y;
                }
                preferred.x = preferred.x.max(self.rect.left());
                preferred.y = preferred.y.max(self.rect.top());
            }
            pos2(
                preferred
                    .x
                    .min((self.rect.right() - size.x - 3.0).max(self.rect.left())),
                preferred
                    .y
                    .min((self.rect.bottom() - size.y - 3.0).max(self.rect.top())),
            )
        };
        let bounds = Rect::from_min_size(origin, size);
        style::paint_tooltip_backdrop_and_shadow(
            &self.painter,
            bounds,
            radius,
            &self.chart.style,
            self.backdrop_is_light(),
            self.scale,
        );
        let background_image = (self.chart.layout == L::Pizza)
            .then_some(self.chart.style.category_options.as_ref())
            .flatten()
            .map(|options| options.tooltip_background_image_key.as_str())
            .filter(|key| !key.is_empty());
        if let Some(key) = background_image {
            if let Some(&(tex_id, _)) = self.textures.and_then(|textures| textures.get(key)) {
                let background = egui::epaint::RectShape::filled(bounds, radius, Color32::WHITE)
                    .with_texture(tex_id, Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)));
                self.painter.add(Shape::Rect(background));
            }
        } else {
            self.painter.rect_filled(bounds, radius, fill);
        }
        style::paint_tooltip_frost_overlay(
            &self.painter,
            bounds,
            radius,
            &self.chart.style,
            self.backdrop_is_light(),
            self.scale,
        );
        self.painter.galley(origin + padding, galley, ink);
    }

    fn bar(&self, rect: Rect, fill: Color32, index: usize, row: &Row, horizontal: bool) {
        self.bar_with_condition(rect, fill, index, 0, row, None, horizontal, None);
    }

    #[allow(clippy::too_many_arguments)]
    fn bar_with_condition(
        &self,
        rect: Rect,
        fill: Color32,
        index: usize,
        row_index: usize,
        row: &Row,
        value: Option<f64>,
        horizontal: bool,
        emphasis: Option<(Color32, f32)>,
    ) {
        if !rect.is_positive() {
            return;
        }
        let (cond_fill, cond_border) = value
            .map(|v| self.evaluate_color_condition(row_index, index, v))
            .unwrap_or((None, None));
        let effective_fill = cond_fill.unwrap_or(fill);
        let emphasized_fill = emphasis.map_or(effective_fill, |(ink, weight)| {
            style::mix(effective_fill, ink, weight)
        });
        if matches!(
            self.chart.style.bar_shape,
            BarShape::Triangle | BarShape::InvertedTriangle
        ) {
            let negative = value.is_some_and(|v| v < 0.0);
            let inverted = self.chart.style.bar_shape == BarShape::InvertedTriangle;
            let flip = negative ^ inverted;
            let verts = if horizontal {
                if flip {
                    [rect.left_center(), rect.right_top(), rect.right_bottom()]
                } else {
                    [rect.right_center(), rect.left_bottom(), rect.left_top()]
                }
            } else if flip {
                [rect.center_bottom(), rect.left_top(), rect.right_top()]
            } else {
                [rect.center_top(), rect.right_bottom(), rect.left_bottom()]
            };
            let stroke = self.resolved_bar_border_stroke(emphasized_fill, index, row, cond_border);
            let gradient = self
                .chart
                .series
                .get(index)
                .and_then(style::Gradient::from_series)
                .map(|mut g| {
                    let tint = |c| emphasis.map_or(c, |(ink, weight)| style::mix(c, ink, weight));
                    g.start = tint(g.start);
                    g.end = tint(g.end);
                    g.middle = g.middle.map(|(offset, c)| (offset, tint(c)));
                    g
                })
                .or_else(|| {
                    (self.chart.style.gradient || row.gradient_end != 0).then(|| style::Gradient {
                        start: emphasis.map_or(lighter(effective_fill, 0.2), |(ink, weight)| {
                            style::mix(lighter(effective_fill, 0.2), ink, weight)
                        }),
                        end: emphasis.map_or(
                            style::color_or(row.gradient_end, effective_fill.gamma_multiply(0.64)),
                            |(ink, weight)| {
                                style::mix(
                                    style::color_or(
                                        row.gradient_end,
                                        effective_fill.gamma_multiply(0.64),
                                    ),
                                    ink,
                                    weight,
                                )
                            },
                        ),
                        middle: None,
                        angle: if horizontal { 90.0 } else { 180.0 },
                    })
                });
            if let Some(gradient) = gradient {
                let mut mesh = egui::Mesh::default();
                let angle = gradient.angle.to_radians();
                let direction = vec2(angle.sin(), -angle.cos());
                let projected = verts.map(|at| (at - rect.center()).dot(direction));
                let min = projected.into_iter().fold(f32::INFINITY, f32::min);
                let max = projected.into_iter().fold(f32::NEG_INFINITY, f32::max);
                let span = (max - min).max(f32::EPSILON);
                for (at, proj) in verts.into_iter().zip(projected) {
                    mesh.colored_vertex(at, gradient.sample((proj - min) / span));
                }
                mesh.add_triangle(0, 1, 2);
                self.painter.add(Shape::mesh(mesh));
                if stroke.width > 0.0 {
                    self.painter.add(Shape::closed_line(verts.to_vec(), stroke));
                }
            } else {
                self.painter.add(Shape::convex_polygon(
                    verts.to_vec(),
                    emphasized_fill,
                    stroke,
                ));
            }
            return;
        }
        if let Some(texture) = self.bar_texture {
            let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
            let tint = Color32::from_white_alpha(emphasized_fill.a());
            if self.chart.style.bar_texture_animation {
                let period = 1.0_f64 / 0.45;
                let phase = if self.unix_seconds.is_finite() {
                    (self.unix_seconds.rem_euclid(period) * 0.45).clamp(0.0, 1.0) as f32
                } else {
                    0.0
                };
                let clipped = self.painter.with_clip_rect(rect);
                let radius = self.bar_radius(rect);
                if horizontal {
                    let shift = phase * rect.width();
                    for offset in [shift - rect.width(), shift] {
                        let r = rect.translate(vec2(offset, 0.0));
                        clipped.add(
                            egui::epaint::RectShape::filled(r, radius, tint)
                                .with_texture(texture, uv),
                        );
                    }
                } else {
                    let shift = phase * rect.height();
                    for offset in [-shift, rect.height() - shift] {
                        let r = rect.translate(vec2(0.0, offset));
                        clipped.add(
                            egui::epaint::RectShape::filled(r, radius, tint)
                                .with_texture(texture, uv),
                        );
                    }
                }
            } else {
                self.painter.add(
                    egui::epaint::RectShape::filled(rect, self.bar_radius(rect), tint)
                        .with_texture(texture, uv),
                );
            }
        } else {
            self.bar_fill(rect, effective_fill, index, row, horizontal, emphasis);
        }
        self.bar_border_with_override(rect, emphasized_fill, index, row, cond_border);
    }

    fn bar_radius(&self, rect: Rect) -> f32 {
        (self.chart.style.corner * self.scale).min(rect.size().min_elem() * 0.5)
    }

    fn bar_fill(
        &self,
        rect: Rect,
        fill: Color32,
        index: usize,
        row: &Row,
        horizontal: bool,
        emphasis: Option<(Color32, f32)>,
    ) {
        let options = &self.chart.style;
        let series = self.chart.series.get(index);
        let tint = |color| emphasis.map_or(color, |(ink, weight)| style::mix(color, ink, weight));
        if let Some(mut gradient) = series.and_then(style::Gradient::from_series) {
            gradient.start = tint(gradient.start);
            gradient.end = tint(gradient.end);
            gradient.middle = gradient.middle.map(|(offset, color)| (offset, tint(color)));
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let gamma = matches!(self.chart.layout, L::StackedColumns | L::PercentColumns)
                && options.grouped_column_layout
                && (gradient.start.a() < 255 || gradient.end.a() < 255)
                && crate::compositing::begin_gamma(&self.painter);
            if horizontal && self.chart.layout == L::HorizontalBubbles && self.bar_texture.is_some()
            {
                gradient.rounded_rectangle(&self.painter, rect, self.bar_radius(rect));
            } else {
                gradient.rectangle(&self.painter, rect);
            }
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if gamma {
                crate::compositing::end_gamma(&self.painter);
            }
        } else if options.gradient || row.gradient_end != 0 {
            style::Gradient {
                start: tint(lighter(fill, 0.2)),
                end: tint(style::color_or(row.gradient_end, fill.gamma_multiply(0.64))),
                middle: None,
                angle: if horizontal { 90.0 } else { 180.0 },
            }
            .rectangle(&self.painter, rect);
        } else {
            self.painter
                .rect_filled(rect, self.bar_radius(rect), tint(fill));
        }
    }

    fn bar_border(&self, rect: Rect, fill: Color32, index: usize, row: &Row) {
        self.bar_border_with_override(rect, fill, index, row, None);
    }

    fn resolved_bar_border_stroke(
        &self,
        fill: Color32,
        index: usize,
        row: &Row,
        override_border: Option<Color32>,
    ) -> Stroke {
        let options = &self.chart.style;
        let width = if override_border.is_some() {
            options.bar_border_width.max(1.5)
        } else {
            options.bar_border_width
        };
        if width <= 0.0 {
            return Stroke::NONE;
        }
        let border = override_border.unwrap_or_else(|| {
            if options.ext().bar_border_follow_color {
                fill
            } else {
                style::color_or(
                    row.border_color,
                    style::color_or(
                        self.chart
                            .series
                            .get(index)
                            .map_or(0, |series| series.border_color),
                        style::color_or(options.bar_border_color, fill),
                    ),
                )
            }
        });
        Stroke::new(width * self.scale, border)
    }

    fn bar_border_with_override(
        &self,
        rect: Rect,
        fill: Color32,
        index: usize,
        row: &Row,
        override_border: Option<Color32>,
    ) {
        let stroke = self.resolved_bar_border_stroke(fill, index, row, override_border);
        if stroke.width > 0.0 {
            let radius = self.bar_radius(rect);
            self.painter
                .rect_stroke(rect, radius, stroke, StrokeKind::Inside);
        }
    }

    fn style_grid(&self) -> Stroke {
        let grid_col = if self.chart.style.grid == 0 {
            self.theme_grid()
        } else {
            color(self.chart.style.grid)
        };
        Stroke::new(0.7, grid_col)
    }
}

pub(super) fn percent_denominator(
    style: &crate::Style,
    rows: &[Row],
    row_index: usize,
    active_series: &[usize],
) -> f64 {
    let row_total = |row: &Row| {
        active_series
            .iter()
            .filter_map(|&index| row.value(index))
            .map(f64::abs)
            .sum::<f64>()
    };
    let raw = match style.percent_denominator_mode {
        PercentDenominatorMode::Max => rows.iter().map(row_total).fold(0.0_f64, f64::max),
        PercentDenominatorMode::Custom => style.percent_denominator_custom.abs(),
        _ => rows.get(row_index).map_or(0.0, row_total),
    };
    raw.max(f64::MIN_POSITIVE)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Scale {
    pub(super) min: f64,
    pub(super) max: f64,
}

impl Scale {
    fn new(
        values: impl IntoIterator<Item = f64>,
        zero: bool,
        min: Option<f64>,
        max: Option<f64>,
    ) -> Self {
        let mut span = if zero {
            (0.0_f64, 0.0_f64)
        } else {
            (f64::INFINITY, f64::NEG_INFINITY)
        };
        for value in values.into_iter().filter(|value| value.is_finite()) {
            span.0 = span.0.min(value);
            span.1 = span.1.max(value);
        }
        if !span.0.is_finite() {
            span = (0.0, 1.0);
        }
        if span.0 == span.1 {
            let padding = if span.0 == 0.0 {
                1.0
            } else {
                span.0.abs() * 0.15
            };
            span.0 -= if zero { 0.0 } else { padding };
            span.1 += padding;
        }
        match (min, max) {
            (Some(min), Some(max)) if max > min => Self { min, max },
            (Some(min), None) if span.1 > min => Self { min, max: span.1 },
            (None, Some(max)) if max > span.0 => Self { min: span.0, max },
            _ => Self {
                min: span.0,
                max: span.1,
            },
        }
    }

    fn unit(self, value: f64) -> f32 {
        if !value.is_finite()
            || !self.min.is_finite()
            || !self.max.is_finite()
            || self.max <= self.min
        {
            return 0.0;
        }
        let span = self.max - self.min;
        let ratio = if span.is_finite() && (value - self.min).is_finite() {
            (value - self.min) / span
        } else {
            let half_min = self.min * 0.5;
            let half_span = self.max * 0.5 - half_min;
            if half_span <= 0.0 || !half_span.is_finite() {
                return 0.0;
            }
            (value * 0.5 - half_min) / half_span
        };
        if ratio.is_finite() {
            ratio.clamp(0.0, 1.0) as f32
        } else {
            0.0
        }
    }

    fn value(self, fraction: f64) -> f64 {
        self.min + (self.max - self.min) * fraction
    }
}

fn color(packed: u32) -> Color32 {
    let [r, g, b, a] = packed.to_be_bytes();
    Color32::from_rgba_unmultiplied(r, g, b, a)
}

fn lighter(fill: Color32, amount: f32) -> Color32 {
    let [r, g, b, alpha] = fill.to_srgba_unmultiplied();
    let mix = |component| f32::from(component).mul_add(1.0 - amount, 255.0 * amount) as u8;
    Color32::from_rgba_unmultiplied(mix(r), mix(g), mix(b), alpha)
}

fn quad(mesh: &mut egui::Mesh, corners: [Pos2; 4], colors: [Color32; 4]) {
    let start = mesh.vertices.len() as u32;
    for (point, color) in corners.into_iter().zip(colors) {
        mesh.colored_vertex(point, color);
    }
    mesh.add_triangle(start, start + 1, start + 2);
    mesh.add_triangle(start, start + 2, start + 3);
}

fn polygon(painter: &Painter, points: impl Into<Vec<Pos2>>, color: Color32) {
    painter.add(Shape::convex_polygon(points.into(), color, Stroke::NONE));
}

fn short_cow(text: &str, maximum: usize) -> std::borrow::Cow<'_, str> {
    if text.len() <= maximum {
        return std::borrow::Cow::Borrowed(text);
    }
    if let Some((byte_idx, _)) = text.char_indices().nth(maximum) {
        let mut result = String::with_capacity(byte_idx + '…'.len_utf8());
        result.push_str(&text[..byte_idx]);
        result.push('…');
        std::borrow::Cow::Owned(result)
    } else {
        std::borrow::Cow::Borrowed(text)
    }
}

fn push_short(out: &mut String, text: &str, maximum: usize) {
    if text.len() <= maximum {
        out.push_str(text);
        return;
    }
    if let Some((byte_idx, _)) = text.char_indices().nth(maximum) {
        out.push_str(&text[..byte_idx]);
        out.push('…');
    } else {
        out.push_str(text);
    }
}

fn short(text: &str, maximum: usize) -> String {
    short_cow(text, maximum).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chart_generated::{
        Bar3dOptionsArgs, CategoryOptionsArgs, ChartRowArgs, ChartSeriesArgs, ChartSnapshot,
        ChartSnapshotArgs, ChartStyleArgs, ColorConditionRuleArgs, GaugeScaleSectionArgs,
    };
    use crate::{
        Bar3dShape, ChartTheme, ColorConditionOp, GaugeAxisShape, GaugePointerType,
        PieDecorationType, PointShape, RotationDirection, TopShapeType, WaterShape, decode_chart,
    };
    use egui::Vec2;

    fn render_snapshot(
        bytes: &[u8],
        pointer: Option<Pos2>,
        elapsed: f64,
        textures: Option<&FxHashMap<String, (TextureId, [f32; 2])>>,
    ) -> (Vec<egui::epaint::ClippedShape>, ChartInteraction) {
        render_snapshot_at(bytes, pointer, elapsed, textures, vec2(400.0, 260.0))
    }

    fn render_snapshot_at(
        bytes: &[u8],
        pointer: Option<Pos2>,
        elapsed: f64,
        textures: Option<&FxHashMap<String, (TextureId, [f32; 2])>>,
        size: Vec2,
    ) -> (Vec<egui::epaint::ClippedShape>, ChartInteraction) {
        let chart = decode_chart(bytes).expect("valid chart snapshot");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, size);
        let mut interaction = ChartInteraction {
            jade: radial::JadeTransition::settled(),
            ..Default::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer {
                position: pointer,
                ..Default::default()
            },
            &mut interaction,
            ChartTime {
                elapsed,
                unix_seconds: elapsed,
            },
            textures,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        (frame.shapes, interaction)
    }

    fn build_chart(
        layout: L,
        rows_spec: &[(&str, &[f64], Option<f64>)],
        build_style: impl for<'b> FnOnce(
            &mut flatbuffers::FlatBufferBuilder<'b>,
        ) -> flatbuffers::WIPOffset<
            crate::chart_generated::ChartStyle<'b>,
        >,
    ) -> Vec<u8> {
        let mut b = flatbuffers::FlatBufferBuilder::new();
        let mut fb_rows = Vec::new();
        for (i, (label, vals, x)) in rows_spec.iter().enumerate() {
            let lbl = b.create_string(label);
            let col = b.create_string(if i % 2 == 0 { "C1" } else { "C2" });
            let from = b.create_string("A");
            let to = b.create_string("B");
            let v = b.create_vector(vals);
            fb_rows.push(crate::chart_generated::ChartRow::create(
                &mut b,
                &ChartRowArgs {
                    label: Some(lbl),
                    column: Some(col),
                    from: Some(from),
                    to: Some(to),
                    values: Some(v),
                    x: x.unwrap_or(f64::NAN),
                    start: i as f64 * 10.0,
                    end: (i + 1) as f64 * 10.0,
                    ..Default::default()
                },
            ));
        }
        let rows = b.create_vector(&fb_rows);
        let s_lbl = b.create_string("系列1");
        let s0 = crate::chart_generated::ChartSeries::create(
            &mut b,
            &ChartSeriesArgs {
                label: Some(s_lbl),
                color: 0x38a2_f4ff,
                ..Default::default()
            },
        );
        let series = b.create_vector(&[s0]);
        let style = build_style(&mut b);
        let snap = ChartSnapshot::create(
            &mut b,
            &ChartSnapshotArgs {
                layout,
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut b, snap);
        b.finished_data().to_vec()
    }

    #[test]
    fn calendar_custom_range_filters_dates_and_uses_configured_month_borders() {
        let snapshot = build_chart(
            L::Calendar,
            &[
                ("2022-01", &[100.0], None),
                ("2022-05", &[200.0], None),
                ("2022-09", &[300.0], None),
            ],
            |builder| {
                let start = builder.create_string("2022-04-01");
                let end = builder.create_string("2022-06-30");
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        calendar_axes: true,
                        calendar_start: Some(start),
                        calendar_end: Some(end),
                        calendar_separator_color: 0xff00_00ff,
                        calendar_separator_width: 5.0,
                        cell_border_color: 0xffff_ffff,
                        cell_border_width: 3.0,
                        ..Default::default()
                    },
                )
            },
        );
        let size = vec2(466.0, 290.0);
        // May 1 is Sunday in week six of the inclusive April–June range.
        let pointer = pos2(46.0 + 404.0 * 5.5 / 14.0, 18.0 + 254.0 * 0.5 / 7.0);
        let (shapes, interaction) = render_snapshot_at(&snapshot, Some(pointer), 0.0, None, size);
        assert_eq!(interaction.last_hit().unwrap().category, "2022-05");
        for month in ["4月", "5月", "6月"] {
            assert!(shapes.iter().any(|item| matches!(
                &item.shape, Shape::Text(text) if text.galley.job.text == month
            )));
        }
        assert!(!shapes.iter().any(|item| matches!(
            &item.shape, Shape::Text(text) if text.galley.job.text == "9月"
        )));
        assert!(shapes.iter().any(|item| matches!(
            &item.shape,
            Shape::LineSegment { stroke, .. } if stroke.color == Color32::RED && stroke.width == 5.0
        )));
        assert!(shapes.iter().any(|item| matches!(
            &item.shape,
            Shape::LineSegment { stroke, .. } if stroke.color == Color32::WHITE && stroke.width == 3.0
        )));
    }

    #[test]
    fn calendar_automatic_range_can_use_data_bounds_or_whole_years() {
        for (show_year, expected_october) in [(false, false), (true, true)] {
            let snapshot = build_chart(
                L::Calendar,
                &[("2022-01", &[100.0], None), ("2022-09", &[300.0], None)],
                |builder| {
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            calendar_axes: true,
                            calendar_show_year: show_year,
                            ..Default::default()
                        },
                    )
                },
            );
            let (shapes, _) = render_snapshot_at(&snapshot, None, 0.0, None, vec2(466.0, 290.0));
            let has_month = |name: &str| {
                shapes.iter().any(|item| {
                    matches!(
                        &item.shape, Shape::Text(text) if text.galley.job.text == name
                    )
                })
            };
            assert!(has_month("1月") && has_month("9月"));
            assert_eq!(has_month("10月"), expected_october);
        }
    }

    #[test]
    fn calendar_reversed_custom_bounds_use_the_days_between_them() {
        let snapshot = build_chart(
            L::Calendar,
            &[
                ("2022-06-30", &[50.0], None),
                ("2022-07-01", &[100.0], None),
            ],
            |builder| {
                let start = builder.create_string("2022-07-01");
                let end = builder.create_string("2022-06-30");
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        calendar_axes: true,
                        calendar_start: Some(start),
                        calendar_end: Some(end),
                        ..Default::default()
                    },
                )
            },
        );
        let pointer = pos2(248.0, 18.0 + 254.0 * 5.5 / 7.0);
        let (shapes, interaction) =
            render_snapshot_at(&snapshot, Some(pointer), 0.0, None, vec2(466.0, 290.0));
        assert_eq!(interaction.last_hit().unwrap().category, "2022-07-01");
        for month in ["6月", "7月"] {
            assert!(shapes.iter().any(|item| matches!(
                &item.shape, Shape::Text(text) if text.galley.job.text == month
            )));
        }
        assert!(!shapes.iter().any(|item| matches!(
            &item.shape, Shape::Text(text) if text.galley.job.text == "1月"
        )));
    }

    #[test]
    fn calendar_preserves_a_twenty_pixel_cell_border() {
        let snapshot = build_chart(L::Calendar, &[("2022-04-01", &[1.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    cell_border_width: 20.0,
                    cell_border_color: 0xffff_ffff,
                    ..Default::default()
                },
            )
        });
        let (shapes, _) = render_snapshot_at(&snapshot, None, 0.0, None, vec2(466.0, 290.0));
        assert!(shapes.iter().any(|item| matches!(
            &item.shape,
            Shape::LineSegment { stroke, .. } if stroke.color == Color32::WHITE && stroke.width == 20.0
        )));
    }

    fn funnel_test_chart(layout: L) -> Chart {
        let snapshot = build_chart(
            layout,
            &[
                ("访问", &[100.0, 80.0], None),
                ("浏览", &[70.0, 50.0], None),
            ],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 466.0,
                        ref_height: 290.0,
                        funnel_pyramid: true,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid funnel");
        chart.series[0].label = "预期".into();
        let mut second = decode_chart(&snapshot).unwrap().series.remove(0);
        second.label = "实际".into();
        chart.series.push(second);
        chart
    }

    fn funnel_test_frame(
        chart: &Chart,
        interaction: &mut ChartInteraction,
        pointer: Option<Pos2>,
        elapsed: f64,
    ) -> Vec<egui::epaint::ClippedShape> {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        draw_interactive(
            &ctx.layer_painter(egui::LayerId::background()),
            chart,
            rect,
            ChartPointer {
                position: pointer,
                ..Default::default()
            },
            interaction,
            ChartTime {
                elapsed,
                unix_seconds: elapsed,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        frame.shapes
    }

    #[test]
    fn waterfall_legend_filters_the_series_but_not_the_total_marker() {
        let snapshot = build_chart(
            L::Waterfall,
            &[("消费", &[20.0], None), ("总计", &[20.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        legend: true,
                        legend_marker: LegendMarker::Circle,
                        legend_marker_size: 14.0,
                        waterfall_total_color: 0x47c5_eeff,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid waterfall chart");
        chart.rows[1].is_total = true;
        chart.rows[1].waterfall_start = Some(0.0);
        chart.rows[1].waterfall_end = Some(20.0);
        let series_color = color(chart.series[0].color);
        let total_color = color(chart.style.waterfall_total_color);

        for (hidden, expected_bars, gray_markers) in [(0, 2, 0), (1, 0, 1), (2, 2, 1), (3, 0, 2)] {
            let mut interaction = ChartInteraction {
                hidden,
                ..Default::default()
            };
            let shapes = funnel_test_frame(&chart, &mut interaction, None, 2.0);
            let bars = shapes
                .iter()
                .filter(|shape| {
                    matches!(
                        &shape.shape,
                        Shape::Rect(rect) if rect.fill == series_color || rect.fill == total_color
                    )
                })
                .count();
            let gray = shapes
                .iter()
                .filter(|shape| {
                    matches!(
                        &shape.shape,
                        Shape::Circle(circle) if circle.fill == Color32::from_gray(204)
                    )
                })
                .count();
            assert_eq!(bars, expected_bars, "hidden={hidden}");
            assert_eq!(gray, gray_markers, "hidden={hidden}");
        }

        let mut interaction = ChartInteraction {
            hidden: 2,
            ..Default::default()
        };
        let shapes = funnel_test_frame(&chart, &mut interaction, None, 2.0);
        let total = shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) if rect.fill == total_color => Some(rect.rect.center()),
                _ => None,
            })
            .expect("total bar remains visible");
        let shapes = funnel_test_frame(&chart, &mut interaction, Some(total), 2.0);
        assert_eq!(
            interaction.last_hit().map(|hit| hit.category.as_str()),
            Some("总计")
        );
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text.contains("总计")
        )));

        let total_height = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Rect(rect) if rect.fill == total_color => Some(rect.rect.height()),
                    _ => None,
                })
                .unwrap_or(0.0)
        };
        let mut transition = ChartInteraction::default();
        let full_height = total_height(&funnel_test_frame(&chart, &mut transition, None, 0.0));
        transition.hidden = 1;
        assert_eq!(
            total_height(&funnel_test_frame(&chart, &mut transition, None, 1.0)),
            0.0
        );
        transition.hidden = 0;
        let start_height = total_height(&funnel_test_frame(&chart, &mut transition, None, 2.0));
        assert!(transition.is_animating());
        let middle_height = total_height(&funnel_test_frame(&chart, &mut transition, None, 2.25));
        assert!(start_height < middle_height && middle_height < full_height);
        let restored_height = total_height(&funnel_test_frame(&chart, &mut transition, None, 3.0));
        assert!((restored_height - full_height).abs() < 0.01);
        assert!(!transition.is_animating());
        transition.hidden = 2;
        let total_hidden_height =
            total_height(&funnel_test_frame(&chart, &mut transition, None, 3.5));
        assert!((total_hidden_height - full_height).abs() < 0.01);
        assert!(!transition.is_animating());
    }

    #[test]
    fn waterfall_hover_preserves_the_paused_carousel_highlight() {
        let snapshot = build_chart(
            L::Waterfall,
            &[
                ("A", &[20.0], None),
                ("B", &[30.0], None),
                ("总计", &[50.0], None),
            ],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        tooltip: true,
                        waterfall_total_color: 0x47c5_eeff,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid waterfall chart");
        chart.rows[2].is_total = true;
        chart.rows[2].waterfall_start = Some(0.0);
        chart.rows[2].waterfall_end = Some(50.0);
        chart.style.highlight_series_colors = vec![0xeeee_ee00];
        chart.style.highlight_border_colors = vec![0x1087_e4ff];
        chart.style.highlight_border_widths = vec![2.0];
        let total_color = color(chart.style.waterfall_total_color);
        let highlight_color = color(0x1087_e4ff);
        let highlighted_x = |shapes: &[egui::epaint::ClippedShape]| {
            shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Rect(rect)
                    if rect.stroke.color == highlight_color && rect.stroke.width > 0.0 =>
                {
                    Some(rect.rect.center().x)
                }
                _ => None,
            })
        };

        let mut stopped = ChartInteraction::default();
        let initial = funnel_test_frame(&chart, &mut stopped, None, 0.0);
        let total = initial
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) if rect.fill == total_color => Some(rect.rect.center()),
                _ => None,
            })
            .expect("total bar");
        let hovered = funnel_test_frame(&chart, &mut stopped, Some(total), 0.5);
        assert!(highlighted_x(&hovered).is_none());
        assert!(hovered.iter().any(|shape| matches!(
            &shape.shape, Shape::Rect(rect) if rect.fill == total_color
        )));
        assert_eq!(
            stopped.last_hit().map(|hit| hit.category.as_str()),
            Some("总计")
        );

        chart.style.animate = true;
        let mut playing = ChartInteraction::default();
        let initial = funnel_test_frame(&chart, &mut playing, None, 2.0);
        let first_x = highlighted_x(&initial).expect("first carousel highlight");
        let hovered = funnel_test_frame(&chart, &mut playing, Some(total), 2.2);
        assert_eq!(highlighted_x(&hovered), Some(first_x));
        assert_eq!(
            playing.last_hit().map(|hit| hit.category.as_str()),
            Some("总计")
        );
        let paused = funnel_test_frame(&chart, &mut playing, Some(total), 8.0);
        assert_eq!(highlighted_x(&paused), Some(first_x));
        funnel_test_frame(&chart, &mut playing, None, 8.1);
        let resumed = funnel_test_frame(&chart, &mut playing, None, 10.1);
        assert_ne!(highlighted_x(&resumed), Some(first_x));

        let mut hidden_total = ChartInteraction {
            hidden: 2,
            ..Default::default()
        };
        let automatic = funnel_test_frame(&chart, &mut hidden_total, None, 5.5);
        assert!(highlighted_x(&automatic).is_some());
        let has_total_tooltip = |shapes: &[egui::epaint::ClippedShape]| {
            shapes.iter().any(|shape| {
                matches!(
                    &shape.shape, Shape::Text(text) if text.galley.job.text == "总计：50"
                )
            })
        };
        assert!(!has_total_tooltip(&automatic));
        let manual = funnel_test_frame(&chart, &mut hidden_total, Some(total), 5.6);
        assert!(has_total_tooltip(&manual));
    }

    #[test]
    fn area_legend_filtering_updates_ticks_and_hides_empty_value_axis() {
        let snapshot = build_chart(L::Area, &[("A", &[650.0], None)], |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs::default(),
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    category_options: Some(options),
                    legend: false,
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&snapshot).expect("valid area chart");
        let mut shown = ChartInteraction::default();
        let shapes = funnel_test_frame(&chart, &mut shown, None, 0.0);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "700"
        )));
        let mut hidden = ChartInteraction {
            hidden: 1,
            ..Default::default()
        };
        let shapes = funnel_test_frame(&chart, &mut hidden, None, 0.0);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "A"
        )));
        assert!(!shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "0" || text.galley.job.text == "700"
        )));

        let fixed = build_chart(L::Area, &[("A", &[650.0], None)], |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs::default(),
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    category_options: Some(options),
                    legend: false,
                    minimum: 0.0,
                    maximum: 100.0,
                    ..Default::default()
                },
            )
        });
        let fixed = decode_chart(&fixed).expect("valid fixed-axis area chart");
        let shapes = funnel_test_frame(&fixed, &mut hidden, None, 1.0);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "100"
        )));
    }

    #[test]
    fn stacked_area_legend_rescales_hides_empty_axis_and_reveals_restored_series() {
        for smooth in [false, true] {
            let snapshot = build_chart(
                L::StackedArea,
                &[("A", &[1048.0, 610.0], None), ("B", &[700.0, 650.0], None)],
                |builder| {
                    let options = crate::chart_generated::CategoryOptions::create(
                        builder,
                        &CategoryOptionsArgs::default(),
                    );
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            category_options: Some(options),
                            legend: false,
                            smooth,
                            animate: false,
                            ..Default::default()
                        },
                    )
                },
            );
            let mut chart = decode_chart(&snapshot).expect("valid stacked area chart");
            chart.series.push(chart.series[0].clone());
            let mut interaction = ChartInteraction::default();
            let all = funnel_test_frame(&chart, &mut interaction, None, 0.0);
            assert!(all.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == "1800"
            )));

            interaction.hidden = 1;
            let filtered = funnel_test_frame(&chart, &mut interaction, None, 1.0);
            assert!(filtered.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == "700"
            )));
            assert!(!filtered.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == "800"
            )));

            interaction.hidden = 3;
            let empty = funnel_test_frame(&chart, &mut interaction, None, 2.0);
            assert!(empty.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == "A"
            )));
            assert!(!empty.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == "0"
            )));

            interaction.hidden = 1;
            funnel_test_frame(&chart, &mut interaction, None, 3.0);
            let halfway = funnel_test_frame(&chart, &mut interaction, None, 3.5);
            assert!(halfway.iter().any(|shape| {
                (shape.clip_rect.max.x - 241.0).abs() < 0.01 && !matches!(shape.shape, Shape::Noop)
            }));
            funnel_test_frame(&chart, &mut interaction, None, 4.1);
            assert!(!interaction.is_animating());

            chart.style.minimum = Some(0.0);
            chart.style.maximum = Some(200.0);
            interaction.hidden = 3;
            let fixed = funnel_test_frame(&chart, &mut interaction, None, 5.0);
            assert!(fixed.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == "200"
            )));
        }
    }

    #[test]
    fn line_legend_filtering_rescales_ticks_and_hides_an_empty_axis() {
        let snapshot = build_chart(
            L::Line,
            &[("A", &[1048.0, 610.0], None), ("B", &[700.0, 650.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        legend: false,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid line chart");
        chart.series.push(chart.series[0].clone());
        let mut interaction = ChartInteraction::default();
        let all = funnel_test_frame(&chart, &mut interaction, None, 0.0);
        assert!(all.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "1200"
        )));
        let category_x = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text == "A" => Some(text.pos.x),
                    _ => None,
                })
                .expect("category label")
        };

        interaction.hidden = 1;
        let filtered = funnel_test_frame(&chart, &mut interaction, None, 1.0);
        assert!(filtered.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "700"
        )));
        assert!(!filtered.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "800"
        )));

        interaction.hidden = 3;
        let empty = funnel_test_frame(&chart, &mut interaction, None, 2.0);
        assert!(empty.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "A"
        )));
        assert!(!empty.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "0"
        )));
        assert!(category_x(&all) - category_x(&empty) > 15.0);

        interaction.hidden = 2;
        funnel_test_frame(&chart, &mut interaction, None, 3.0);
        assert!(interaction.is_animating());
        funnel_test_frame(&chart, &mut interaction, None, 4.1);
        assert!(!interaction.is_animating());

        chart.style.minimum = Some(0.0);
        chart.style.maximum = Some(200.0);
        interaction.hidden = 3;
        let fixed = funnel_test_frame(&chart, &mut interaction, None, 5.0);
        assert!(fixed.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "200"
        )));
    }

    #[test]
    fn restored_line_series_reveals_even_when_carousel_is_disabled() {
        let snapshot = build_chart(
            L::Line,
            &[("A", &[400.0], None), ("B", &[650.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        legend: false,
                        animate: false,
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&snapshot).expect("valid line chart");
        let mut interaction = ChartInteraction::default();
        funnel_test_frame(&chart, &mut interaction, None, 0.0);
        interaction.hidden = 1;
        funnel_test_frame(&chart, &mut interaction, None, 1.0);
        interaction.hidden = 0;
        funnel_test_frame(&chart, &mut interaction, None, 2.0);
        assert!(interaction.is_animating());
        let midway = funnel_test_frame(&chart, &mut interaction, None, 2.5);
        assert!(midway.iter().any(|shape| {
            (shape.clip_rect.max.x - 245.0).abs() < 0.01 && !matches!(shape.shape, Shape::Noop)
        }));
        let finished = funnel_test_frame(&chart, &mut interaction, None, 3.0);
        assert!(!interaction.is_animating());
        assert!(
            !finished
                .iter()
                .any(|shape| (shape.clip_rect.max.x - 245.0).abs() < 0.01)
        );
    }

    #[test]
    fn hidden_category_line_legend_uses_the_reference_disabled_marker() {
        let snapshot = build_chart(L::Line, &[("A", &[400.0], None)], |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs::default(),
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    category_options: Some(options),
                    legend: true,
                    legend_marker: LegendMarker::Circle,
                    legend_marker_size: 18.0,
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&snapshot).expect("valid line chart");
        let mut interaction = ChartInteraction {
            hidden: 1,
            ..Default::default()
        };
        let shapes = funnel_test_frame(&chart, &mut interaction, None, 1.0);
        let gray = Color32::from_gray(204);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Circle(circle) if circle.fill == gray
        )));
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::LineSegment { stroke, .. } if stroke.color == gray
        )));
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text)
                if text.galley.job.text == "系列1" && text.override_text_color.is_none()
        )));
    }

    #[test]
    fn outlined_line_and_area_legends_use_reference_size_and_white_centers() {
        for (layout, marker) in [
            (L::Line, LegendMarker::LineSquareEmpty),
            (L::Line, LegendMarker::LineCircle),
            (L::Area, LegendMarker::LineSquareEmpty),
        ] {
            for size in [18.0, 30.0] {
                let snapshot = build_chart(layout, &[("A", &[400.0], None)], |builder| {
                    let options = crate::chart_generated::CategoryOptions::create(
                        builder,
                        &CategoryOptionsArgs::default(),
                    );
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            category_options: Some(options),
                            legend: true,
                            legend_marker: marker,
                            legend_marker_size: size,
                            legend_font_size: 12.0,
                            ref_width: 466.0,
                            ref_height: 290.0,
                            ..Default::default()
                        },
                    )
                });
                let chart = decode_chart(&snapshot).expect("valid line or area chart");
                for hidden in [0, 1] {
                    let mut interaction = ChartInteraction {
                        hidden,
                        ..Default::default()
                    };
                    let shapes = funnel_test_frame(&chart, &mut interaction, None, 1.0);
                    let tint = if hidden == 0 {
                        Color32::from_rgb(56, 162, 244)
                    } else {
                        Color32::from_gray(204)
                    };
                    assert!(shapes.iter().any(|shape| matches!(
                        &shape.shape, Shape::LineSegment { points, stroke }
                            if stroke.color == tint
                                && (points[1].x - points[0].x - size).abs() < 0.01
                                && (points[0].y - 13.0).abs() < 0.01
                    )));
                    if marker == LegendMarker::LineSquareEmpty {
                        assert!(shapes.iter().any(|shape| matches!(
                            &shape.shape, Shape::Rect(rect)
                                if rect.fill == Color32::WHITE
                                    && (rect.rect.width() - size * 0.54).abs() < 0.01
                                    && (rect.rect.center().y - 13.0).abs() < 0.01
                        )));
                    } else {
                        assert!(shapes.iter().any(|shape| matches!(
                            &shape.shape, Shape::Circle(circle)
                                if circle.fill == Color32::WHITE
                                    && (circle.radius - size * 0.25).abs() < 0.01
                                    && (circle.center.y - 13.0).abs() < 0.01
                        )));
                    }
                }
            }
        }
    }

    #[test]
    fn filled_area_legends_use_reference_size_position_and_hidden_color() {
        for (smooth, size) in [(false, 18.0), (false, 30.0), (true, 18.0), (true, 30.0)] {
            let snapshot = build_chart(L::Area, &[("A", &[400.0], None)], |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        smooth,
                        legend: true,
                        legend_marker: LegendMarker::LineCircle,
                        legend_marker_size: size,
                        legend_font_size: 12.0,
                        ref_width: 466.0,
                        ref_height: 290.0,
                        ..Default::default()
                    },
                )
            });
            let chart = decode_chart(&snapshot).expect("valid area chart");
            let mut interaction = ChartInteraction {
                hidden: 1,
                ..Default::default()
            };
            let shapes = funnel_test_frame(&chart, &mut interaction, None, 1.0);
            let gray = Color32::from_gray(204);
            assert!(shapes.iter().any(|shape| matches!(
                &shape.shape,
                Shape::LineSegment { points, stroke }
                    if stroke.color == gray
                        && (points[1].x - points[0].x - size).abs() < 0.01
                        && (points[0].y - 13.0).abs() < 0.01
            )));
            assert!(shapes.iter().any(|shape| matches!(
                &shape.shape, Shape::Circle(circle)
                    if circle.fill == gray
                        && (circle.radius - size * 0.2).abs() < 0.01
                        && (circle.center.y - 13.0).abs() < 0.01
            )));
            assert!(shapes.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text)
                    if text.galley.job.text == "系列1" && text.override_text_color.is_none()
            )));
        }
    }

    #[test]
    fn stacked_area_legend_keeps_reference_marker_size_and_disabled_color() {
        let snapshot = build_chart(L::StackedArea, &[("A", &[400.0], None)], |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs::default(),
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    category_options: Some(options),
                    legend: true,
                    legend_marker: LegendMarker::LineCircle,
                    legend_marker_size: 18.0,
                    legend_font_size: 12.0,
                    ref_width: 466.0,
                    ref_height: 290.0,
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&snapshot).expect("valid stacked area chart");
        let mut interaction = ChartInteraction {
            hidden: 1,
            ..Default::default()
        };
        let shapes = funnel_test_frame(&chart, &mut interaction, None, 1.0);
        let gray = Color32::from_gray(204);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::LineSegment { points, stroke }
                if stroke.color == gray
                    && (points[1].x - points[0].x - 26.1).abs() < 0.01
                    && (points[0].y - 13.0).abs() < 0.01
        )));
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Circle(circle) if circle.fill == gray
        )));
    }

    #[test]
    fn stacked_bar_reference_padding_moves_with_the_authored_margins() {
        let snapshot = build_chart(
            L::StackedBars,
            &[
                ("A", &[1048.0], None),
                ("B", &[735.0], None),
                ("C", &[580.0], None),
                ("D", &[1005.0], None),
                ("E", &[700.0], None),
                ("F", &[800.0], None),
            ],
            |builder| {
                let padding = builder.create_vector(&[f32::NAN, 20.0, f32::NAN, 40.0]);
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        horizontal_contain_labels: true,
                        padding: Some(padding),
                        category_options: Some(options),
                        visible_categories: 6,
                        show_x: false,
                        show_y: true,
                        legend: true,
                        labels: true,
                        bar_width_px: 8.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid stacked bars");
        let bars = |chart: &Chart| {
            let shapes = funnel_test_frame(chart, &mut ChartInteraction::default(), None, 0.0);
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Rect(rect) if rect.fill == Color32::from_rgb(56, 162, 244) => {
                        Some(rect.rect)
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let initial = bars(&chart);
        assert_eq!(initial.len(), 6);
        chart.style.padding[3] = Some(60.0);
        let moved = bars(&chart);
        assert!((moved[0].left() - initial[0].left() - 20.0).abs() < 0.1);

        chart.style.padding[3] = Some(40.0);
        chart.style.padding[0] = Some(20.0);
        let top = bars(&chart);
        assert!(top[0].center().y - initial[0].center().y > 8.0);
        assert!((top[5].center().y - initial[5].center().y).abs() < 2.0);

        chart.style.horizontal_contain_labels = false;
        chart.style.padding = [Some(59.0), Some(67.0), Some(23.0), Some(97.0)];
        let legacy = bars(&chart);
        assert!((legacy[0].left() - 97.0).abs() < 0.1);
    }

    #[test]
    fn gradient_bar_uses_reference_auto_ticks_and_above_label_padding() {
        let snapshot = build_chart(
            L::Bars,
            &[("示例1", &[1948.0], None), ("示例2", &[735.0], None)],
            |builder| {
                let padding = builder.create_vector(&[f32::NAN, 40.0, f32::NAN, 50.0]);
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        horizontal_contain_labels: true,
                        horizontal_nearest_ticks: true,
                        padding: Some(padding),
                        y_label_pos: crate::AxisLabelPos::Above,
                        show_x: true,
                        show_x_label: true,
                        show_y: true,
                        show_y_label: true,
                        legend: true,
                        labels: true,
                        bar_width_px: 8.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid gradient bars");
        let frame =
            |chart: &Chart| funnel_test_frame(chart, &mut ChartInteraction::default(), None, 0.0);
        let shapes = frame(&chart);
        let ticks = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let text = ticks(&shapes);
        assert!(text.iter().any(|label| label == "2100"));
        assert!(text.iter().any(|label| label == "300"));
        let bars = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Rect(rect) if rect.fill == Color32::from_rgb(56, 162, 244) => {
                    Some(rect.rect)
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(bars.len(), 2);
        assert!((bars[0].left() - 50.0).abs() < 0.1);

        chart.style.padding[3] = Some(70.0);
        let moved = frame(&chart);
        assert!(moved.iter().any(|shape| matches!(
            &shape.shape, Shape::Rect(rect)
                if rect.fill == Color32::from_rgb(56, 162, 244)
                    && (rect.rect.left() - 70.0).abs() < 0.1
        )));

        chart.style.horizontal_nearest_ticks = false;
        let legacy_ticks = ticks(&frame(&chart));
        assert!(legacy_ticks.iter().any(|label| label == "2000"));
        assert!(legacy_ticks.iter().any(|label| label == "500"));

        chart.style.horizontal_nearest_ticks = true;
        chart.rows[0].values[0] = Some(1048.0);
        let smaller_ticks = ticks(&frame(&chart));
        assert!(smaller_ticks.iter().any(|label| label == "1200"));
        assert!(smaller_ticks.iter().any(|label| label == "200"));

        chart.style.maximum = Some(1500.0);
        chart.style.axis_interval_y = Some(500.0);
        let custom_ticks = ticks(&frame(&chart));
        assert!(custom_ticks.iter().any(|label| label == "1500"));
        assert!(custom_ticks.iter().any(|label| label == "500"));
    }

    #[test]
    fn gradient_bar_category_labels_follow_the_top_of_each_visible_row() {
        let snapshot = build_chart(
            L::Bars,
            &[
                ("A", &[1948.0], None),
                ("B", &[735.0], None),
                ("C", &[580.0], None),
                ("D", &[1005.0], None),
                ("E", &[700.0], None),
            ],
            |builder| {
                let padding = builder.create_vector(&[51.0_f32, 40.0, 10.0, 50.0]);
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 466.0,
                        ref_height: 290.0,
                        horizontal_contain_labels: true,
                        horizontal_nearest_ticks: true,
                        padding: Some(padding),
                        y_label_pos: crate::AxisLabelPos::Above,
                        visible_categories: 5,
                        show_x: false,
                        show_y: true,
                        show_y_label: true,
                        bar_width_px: 8.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid gradient bars");
        for count in [5, 3] {
            chart.style.visible_categories = Some(count);
            let shapes = funnel_test_frame(&chart, &mut ChartInteraction::default(), None, 0.0);
            let label_center = shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == "A" => {
                    Some(text.pos.y + text.galley.size().y * 0.5)
                }
                _ => None,
            });
            let bar_center = shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Rect(rect) if rect.fill == Color32::from_rgb(56, 162, 244) => {
                    Some(rect.rect.center().y)
                }
                _ => None,
            });
            let label_center = label_center.expect("category label");
            let bar_center = bar_center.expect("first bar");
            assert!((label_center - 51.0).abs() < 0.1);
            assert!((bar_center - label_center - 229.0 / (2 * count) as f32).abs() < 0.1);
        }
    }

    #[test]
    fn gradient_bar_scroll_rescales_to_each_visible_window() {
        let snapshot = build_chart(
            L::Bars,
            &[
                ("A", &[1948.0], None),
                ("B", &[735.0], None),
                ("C", &[580.0], None),
                ("D", &[1005.0], None),
                ("E", &[700.0], None),
                ("F", &[808.0], None),
            ],
            |builder| {
                let padding = builder.create_vector(&[51.0_f32, 40.0, 10.0, 50.0]);
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                        delay: 0.0,
                        scroll_duration: 0.5,
                        scroll_hold: 2.0,
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 466.0,
                        ref_height: 290.0,
                        horizontal_contain_labels: true,
                        horizontal_nearest_ticks: true,
                        padding: Some(padding),
                        category_options: Some(options),
                        visible_categories: 5,
                        show_x: true,
                        show_x_label: true,
                        show_y: true,
                        show_y_label: true,
                        animate: true,
                        bar_width_px: 8.0,
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&snapshot).expect("valid scrolling gradient bars");
        let frame = |time| funnel_test_frame(&chart, &mut ChartInteraction::default(), None, time);
        let widths = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Rect(rect) if rect.fill == Color32::from_rgb(56, 162, 244) => {
                        Some(rect.rect.width())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let has_tick = |shapes: &[egui::epaint::ClippedShape], tick: &str| {
            shapes.iter().any(|shape| {
                matches!(
                    &shape.shape, Shape::Text(text) if text.galley.job.text == tick
                )
            })
        };
        let first = frame(1.0);
        let moving = frame(2.25);
        let second = frame(2.5);
        assert!(has_tick(&first, "2100"));
        assert!(has_tick(&second, "1200"));
        let before = widths(&first)[1];
        let during = widths(&moving)[1];
        let after = widths(&second)[0];
        assert!(before < during && during < after);
        assert!((after / before - 2100.0 / 1200.0).abs() < 0.01);

        for pointer in [pos2(100.0, 73.0), pos2(460.0, 280.0)] {
            let mut interaction = ChartInteraction::default();
            let _ = funnel_test_frame(&chart, &mut interaction, None, 1.0);
            let _ = funnel_test_frame(&chart, &mut interaction, Some(pointer), 1.1);
            let paused = funnel_test_frame(&chart, &mut interaction, Some(pointer), 5.0);
            assert!(has_tick(&paused, "2100"));
            assert!(has_tick(&paused, "A"));
            assert!(!has_tick(&paused, "F"));
            let _ = funnel_test_frame(&chart, &mut interaction, None, 5.1);
            let resumed = funnel_test_frame(&chart, &mut interaction, None, 6.7);
            assert!(has_tick(&resumed, "1200"));
            assert!(has_tick(&resumed, "F"));
        }

        let mut interaction = ChartInteraction::default();
        let moving = funnel_test_frame(&chart, &mut interaction, None, 2.25);
        let _ = funnel_test_frame(&chart, &mut interaction, Some(pos2(460.0, 280.0)), 2.25);
        let paused = funnel_test_frame(&chart, &mut interaction, Some(pos2(460.0, 280.0)), 7.25);
        assert!((widths(&moving)[1] - widths(&paused)[1]).abs() < 0.01);
        let _ = funnel_test_frame(&chart, &mut interaction, None, 7.25);
        let resumed = funnel_test_frame(&chart, &mut interaction, None, 7.5);
        assert!(has_tick(&resumed, "F"));

        let mut interaction = ChartInteraction::default();
        let _ = funnel_test_frame(&chart, &mut interaction, Some(pos2(100.0, 73.0)), 1.1);
        let mut different_chart = chart.clone();
        different_chart.layout = L::Line;
        let _ = funnel_test_frame(&different_chart, &mut interaction, None, 2.0);
        let returned = funnel_test_frame(&chart, &mut interaction, None, 4.2);
        assert!(has_tick(&returned, "F"));
    }

    #[test]
    fn restored_area_series_clips_its_geometry_until_reveal_finishes() {
        let snapshot = build_chart(
            L::Area,
            &[("A", &[400.0], None), ("B", &[650.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        legend: false,
                        animate: false,
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&snapshot).expect("valid area chart");
        let mut interaction = ChartInteraction::default();
        funnel_test_frame(&chart, &mut interaction, None, 0.0);
        interaction.hidden = 1;
        funnel_test_frame(&chart, &mut interaction, None, 1.0);
        interaction.hidden = 0;
        funnel_test_frame(&chart, &mut interaction, None, 2.0);
        assert!(interaction.is_animating());
        let midway = funnel_test_frame(&chart, &mut interaction, None, 2.5);
        assert!(midway.iter().any(|shape| {
            (shape.clip_rect.max.x - 241.0).abs() < 0.01 && !matches!(shape.shape, Shape::Noop)
        }));
        let finished = funnel_test_frame(&chart, &mut interaction, None, 3.0);
        assert!(!interaction.is_animating());
        assert!(
            !finished
                .iter()
                .any(|shape| (shape.clip_rect.max.x - 241.0).abs() < 0.01)
        );
    }

    #[test]
    fn area_legend_rescale_moves_existing_series_over_multiple_frames() {
        let snapshot = build_chart(
            L::Area,
            &[("A", &[1048.0, 610.0], None), ("B", &[700.0, 650.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        legend: false,
                        animate: false,
                        line_width: 2.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid area chart");
        let mut second = decode_chart(&snapshot).unwrap().series.remove(0);
        second.color = 0x00ff_00ff;
        chart.series.push(second);
        let green_y = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Path(path)
                        if path.stroke.color == egui::epaint::ColorMode::Solid(Color32::GREEN) =>
                    {
                        path.points.first().map(|point| point.y)
                    }
                    _ => None,
                })
                .expect("green line")
        };
        let mut interaction = ChartInteraction {
            hidden: 1,
            ..Default::default()
        };
        let old = green_y(&funnel_test_frame(&chart, &mut interaction, None, 0.0));
        interaction.hidden = 0;
        let start = green_y(&funnel_test_frame(&chart, &mut interaction, None, 1.0));
        let midway = green_y(&funnel_test_frame(&chart, &mut interaction, None, 1.3));
        let end = green_y(&funnel_test_frame(&chart, &mut interaction, None, 1.61));
        assert!((old - start).abs() < 0.01);
        assert!(start < midway && midway < end);
    }

    #[test]
    fn hidden_area_markers_fade_without_remaining_interactive() {
        let snapshot = build_chart(
            L::Area,
            &[("A", &[1048.0, 610.0], None), ("B", &[700.0, 650.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        legend: false,
                        points: true,
                        point_radius: 4.0,
                        point_shape: PointShape::Circle,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid area chart");
        let mut second = decode_chart(&snapshot).unwrap().series.remove(0);
        second.color = 0x00ff_00ff;
        chart.series.push(second);
        let mut interaction = ChartInteraction::default();
        let initial = funnel_test_frame(&chart, &mut interaction, None, 0.0);
        let blue = Color32::from_rgb(0x38, 0xa2, 0xf4);
        let old_point = initial
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Circle(circle) if circle.fill == blue => Some(circle.center),
                _ => None,
            })
            .expect("blue marker");
        interaction.hidden = 1;
        funnel_test_frame(&chart, &mut interaction, Some(old_point), 1.0);
        let fading = funnel_test_frame(&chart, &mut interaction, Some(old_point), 1.25);
        assert!(fading.iter().any(|shape| matches!(
            &shape.shape, Shape::Circle(circle)
                if circle.fill.a() > 0 && circle.fill.a() < 255
                    && circle.center.distance(old_point) < 0.01
        )));
        assert!(
            interaction
                .last_hit()
                .is_none_or(|hit| hit.series_index != 0)
        );
        let finished = funnel_test_frame(&chart, &mut interaction, None, 1.51);
        assert!(!finished.iter().any(|shape| matches!(
            &shape.shape, Shape::Circle(circle) if circle.center.distance(old_point) < 0.01
        )));
    }

    #[test]
    fn funnel_hidden_maximum_does_not_rescale_the_remaining_category() {
        let chart = funnel_test_chart(L::Funnel);
        let mut full = ChartInteraction::default();
        let mut hidden = ChartInteraction {
            hidden: 1,
            ..Default::default()
        };
        let full = funnel_test_frame(&chart, &mut full, None, 0.0);
        let hidden = funnel_test_frame(&chart, &mut hidden, None, 0.0);
        let first_width = |shapes: Vec<egui::epaint::ClippedShape>| {
            shapes
                .into_iter()
                .find_map(|shape| match shape.shape {
                    Shape::Path(path) if path.points.len() == 4 => {
                        Some(path.points[1].x - path.points[0].x)
                    }
                    _ => None,
                })
                .expect("funnel segment")
        };
        assert!((first_width(hidden) / first_width(full) - 0.7).abs() < 0.001);
    }

    #[test]
    fn compare_funnel_tooltip_reports_both_series_and_the_topmost_hit() {
        let chart = funnel_test_chart(L::CompareFunnel);
        let mut interaction = ChartInteraction::default();
        let shapes = funnel_test_frame(&chart, &mut interaction, Some(pos2(233.0, 70.0)), 0.0);
        let texts: Vec<_> = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        assert!(texts.contains(&"预期： 访问：100"), "{texts:?}");
        assert!(texts.contains(&"实际： 访问：80"), "{texts:?}");
        assert_eq!(interaction.last_hit().unwrap().series_index, 1);
        assert_eq!(
            shapes
                .iter()
                .filter(|shape| matches!(shape.shape, Shape::Circle(_)))
                .count(),
            2
        );
    }

    #[test]
    fn funnel_tooltip_uses_its_own_number_and_name_settings() {
        let mut chart = funnel_test_chart(L::Funnel);
        chart.rows[0].values[0] = Some(1200.5);
        chart.style.tooltip_field_name_size = 19.0;
        let mut tooltip = crate::model::CategoryStyle::radar_tooltip(&chart.style);
        tooltip.tooltip_decimals = Some(2);
        tooltip.tooltip_pad_zeros = true;
        tooltip.tooltip_comma = true;
        chart.style.category_options = Some(tooltip);
        let mut interaction = ChartInteraction::default();
        let shapes = funnel_test_frame(&chart, &mut interaction, Some(pos2(233.0, 70.0)), 0.0);
        let tooltip = shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == "访问：1,200.50" => Some(text),
                _ => None,
            })
            .expect("formatted tooltip");
        assert_eq!(tooltip.galley.job.sections[0].format.font_id.size, 19.0);
    }

    #[test]
    fn funnel_percentage_uses_reference_denominators_even_when_a_category_is_hidden() {
        for (layout, pointer, expected) in [
            (L::Funnel, pos2(233.0, 70.0), vec!["访问：100.00%"]),
            (
                L::CompareFunnel,
                pos2(233.0, 70.0),
                vec!["预期： 访问：58.82%", "实际： 访问：61.54%"],
            ),
            (
                L::SymmetricFunnel,
                pos2(150.0, 90.0),
                vec!["访问： 预期：58.82%"],
            ),
        ] {
            let mut chart = funnel_test_chart(layout);
            let mut tooltip = crate::model::CategoryStyle::radar_tooltip(&chart.style);
            tooltip.tooltip_formats[0] = crate::AxisValueFormat::Percent;
            tooltip.tooltip_decimals = Some(2);
            tooltip.tooltip_pad_zeros = true;
            chart.style.category_options = Some(tooltip);
            let mut interaction = ChartInteraction::default();
            let shapes = funnel_test_frame(&chart, &mut interaction, Some(pointer), 0.0);
            for text in expected {
                assert!(
                    shapes.iter().any(|shape| matches!(
                        &shape.shape, Shape::Text(item) if item.galley.job.text == text
                    )),
                    "{layout:?}: missing {text}"
                );
            }
            interaction = ChartInteraction {
                hidden: 1,
                ..Default::default()
            };
            let shapes = funnel_test_frame(&chart, &mut interaction, Some(pointer), 0.0);
            let hidden_text = match layout {
                L::Funnel => "浏览：70.00%",
                L::CompareFunnel => "预期： 浏览：41.18%",
                _ => "浏览： 预期：41.18%",
            };
            assert!(
                shapes.iter().any(|shape| matches!(
                    &shape.shape, Shape::Text(item) if item.galley.job.text == hidden_text
                )),
                "{layout:?}: missing {hidden_text}"
            );
        }
    }

    #[test]
    fn symmetric_funnel_tooltip_follows_the_selected_half() {
        let chart = funnel_test_chart(L::SymmetricFunnel);
        for (pointer, expected, series) in [
            (pos2(150.0, 90.0), "访问： 预期：100", 0),
            (pos2(316.0, 90.0), "访问： 实际：80", 1),
        ] {
            let mut interaction = ChartInteraction::default();
            let shapes = funnel_test_frame(&chart, &mut interaction, Some(pointer), 0.0);
            assert!(shapes.iter().any(|shape| matches!(
                &shape.shape, Shape::Text(text) if text.galley.job.text == expected
            )));
            assert_eq!(interaction.last_hit().unwrap().series_index, series);
        }
    }

    #[test]
    fn waterball_rectangle_has_flat_sides_and_a_matching_outline() {
        let snapshot = |rectangular, distance, width| {
            build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 375.0,
                        ref_height: 232.0,
                        water_rect: rectangular,
                        water_outline_color: 0x7076_87ad,
                        water_outline_width: width,
                        water_outline_distance: distance,
                        ..Default::default()
                    },
                )
            })
        };
        let size = vec2(375.0, 232.0);
        let center = pos2(size.x / 2.0, size.y / 2.0);
        let outline_radius = size.y * 0.5 * 0.9;
        let radius = outline_radius - 8.0 - 1.0;
        let (square, _) = render_snapshot_at(&snapshot(true, 8.0, 2.0), None, 0.0, None, size);
        let (circle, _) = render_snapshot_at(&snapshot(false, 8.0, 2.0), None, 0.0, None, size);
        let (wide, _) = render_snapshot_at(&snapshot(true, 8.0, 10.0), None, 0.0, None, size);
        let has_bottom_corner = |shapes: &[egui::epaint::ClippedShape], radius: f32| {
            shapes.iter().any(|shape| match &shape.shape {
                Shape::Mesh(mesh) => mesh.vertices.iter().any(|vertex| {
                    (vertex.pos.x - (center.x - radius)).abs() < 0.1
                        && (vertex.pos.y - (center.y + radius)).abs() < 0.1
                }),
                _ => false,
            })
        };
        assert!(has_bottom_corner(&square, radius));
        assert!(!has_bottom_corner(&circle, radius));
        assert!(has_bottom_corner(&wide, outline_radius - 8.0 - 5.0));
        assert!(square.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Rect(rect)
                if (rect.rect.width() - outline_radius * 2.0).abs() < 0.1
                    && rect.stroke.width == 2.0
        )));
        assert!(circle.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Circle(outline) if (outline.radius - outline_radius).abs() < 0.1
        )));
        assert!(wide.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Rect(rect)
                if (rect.rect.width() - outline_radius * 2.0).abs() < 0.1
                    && rect.stroke.width == 10.0
        )));
    }

    #[test]
    fn waterball_label_can_show_the_fraction_or_percentage() {
        for (number, expected) in [(true, "0.50"), (false, "50.00%")] {
            let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        labels: true,
                        precision: 2,
                        label_pad_zeros: true,
                        water_label_number: number,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
            assert!(shapes.iter().any(|shape| matches!(
                &shape.shape,
                Shape::Text(text) if text.galley.job.text == expected
            )));
        }
    }

    #[test]
    fn waterball_reports_a_hit_without_a_tooltip() {
        let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    tooltip: true,
                    labels: true,
                    ..Default::default()
                },
            )
        });
        for pointer in [pos2(200.0, 130.0), pos2(200.0, 180.0)] {
            let (shapes, interaction) = render_snapshot(&snapshot, Some(pointer), 0.0, None);
            assert_eq!(
                interaction.last_hit.as_ref().map(|hit| hit.value),
                Some(50.0)
            );
            assert!(!shapes.iter().any(|shape| matches!(
                &shape.shape,
                Shape::Text(text) if text.galley.job.text.contains("苹果")
            )));
        }
    }

    #[test]
    fn jade_restored_ring_sweeps_in_without_moving_the_other_ring() {
        let snapshot = build_chart(
            L::Jade,
            &[("一", &[50.0], None), ("二", &[70.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: false,
                        legend: false,
                        labels: false,
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&snapshot).expect("jade chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let frame = |interaction: &mut ChartInteraction, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer::default(),
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut output = ctx.end_pass();
            output.textures_delta.clear();
            output.shapes
        };
        let mesh_vertices = |shapes: &[egui::epaint::ClippedShape], tint| {
            shapes.iter().find_map(|item| match &item.shape {
                Shape::Mesh(mesh) if mesh.vertices.first().is_some_and(|v| v.color == tint) => {
                    Some(mesh.vertices.len())
                }
                _ => None,
            })
        };
        frame(&mut interaction, 0.0);
        frame(&mut interaction, 1.0);
        interaction.hidden = 1;
        frame(&mut interaction, 2.0);
        interaction.hidden = 0;
        frame(&mut interaction, 3.0);
        assert!(interaction.is_animating());
        let midway = frame(&mut interaction, 3.5);
        let complete = frame(&mut interaction, 4.0);
        let first = color(0x38a2_f4ff);
        let second = color(0x42d3_c1ff);
        assert!(mesh_vertices(&midway, first).unwrap() < mesh_vertices(&complete, first).unwrap());
        assert_eq!(
            mesh_vertices(&midway, second),
            mesh_vertices(&complete, second)
        );
        assert!(!interaction.is_animating());
    }

    #[test]
    fn jade_data_changes_replay_visible_rings_without_resetting_legend() {
        let snapshot = build_chart(
            L::Jade,
            &[("一", &[50.0], None), ("二", &[70.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: false,
                        legend: false,
                        labels: false,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("jade chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let frame = |chart: &Chart, interaction: &mut ChartInteraction, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                chart,
                rect,
                ChartPointer::default(),
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut output = ctx.end_pass();
            output.textures_delta.clear();
            output.shapes
        };
        let mesh_vertices = |shapes: &[egui::epaint::ClippedShape], tint| {
            shapes.iter().find_map(|item| match &item.shape {
                Shape::Mesh(mesh) if mesh.vertices.first().is_some_and(|v| v.color == tint) => {
                    Some(mesh.vertices.len())
                }
                _ => None,
            })
        };
        let first = color(0x38a2_f4ff);
        let second = color(0x42d3_c1ff);
        frame(&chart, &mut interaction, 0.0);
        frame(&chart, &mut interaction, 1.0);
        assert!(!interaction.is_animating());

        chart.rows[0].values[0] = Some(60.0);
        let start = frame(&chart, &mut interaction, 2.0);
        assert_eq!(mesh_vertices(&start, first), None);
        assert_eq!(mesh_vertices(&start, second), None);
        assert!(interaction.is_animating());
        let midway = frame(&chart, &mut interaction, 2.5);
        let complete = frame(&chart, &mut interaction, 3.0);
        for tint in [first, second] {
            assert!(
                mesh_vertices(&midway, tint).unwrap() < mesh_vertices(&complete, tint).unwrap()
            );
        }
        assert!(!interaction.is_animating());

        interaction.hidden = 2;
        frame(&chart, &mut interaction, 4.0);
        chart.rows[0].label = "更名".into();
        let renamed = frame(&chart, &mut interaction, 5.0);
        assert_eq!(interaction.hidden, 2);
        assert_eq!(mesh_vertices(&renamed, first), None);
        let complete = frame(&chart, &mut interaction, 6.0);
        assert!(mesh_vertices(&complete, first).is_some());
        assert_eq!(mesh_vertices(&complete, second), None);
        assert!(!interaction.is_animating());
        frame(&chart, &mut interaction, 7.0);
        assert!(!interaction.is_animating());

        chart.rows[0].values[0] = None;
        frame(&chart, &mut interaction, 8.0);
        assert!(interaction.is_animating());
        frame(&chart, &mut interaction, 9.0);
        assert!(!interaction.is_animating());
        chart.rows[0].values[0] = Some(60.0);
        frame(&chart, &mut interaction, 10.0);
        assert!(interaction.is_animating());
    }

    #[test]
    fn jade_carousel_keeps_hovered_ring_highlighted_over_blank_space() {
        let snapshot = build_chart(
            L::Jade,
            &[("一", &[50.0], None), ("二", &[70.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        delay: 1.0,
                        row_hold: 2.0,
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        tooltip: true,
                        legend: false,
                        radial_selected_color: 0xff00_00ff,
                        jade_max_value: 100.0,
                        start_angle: 180.0,
                        end_angle: 540.0,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&snapshot).expect("jade chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let frame = |interaction: &mut ChartInteraction, pointer, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer {
                    position: pointer,
                    ..Default::default()
                },
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut output = ctx.end_pass();
            output.textures_delta.clear();
            output.shapes
        };
        let highlighted_radius = |shapes: &[egui::epaint::ClippedShape]| {
            shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Mesh(mesh) => mesh.vertices.iter().find_map(|vertex| {
                    (vertex.color == Color32::RED)
                        .then_some(vertex.pos.distance(pos2(200.0, 130.0)))
                }),
                _ => None,
            })
        };
        let has_tooltip = |shapes: &[egui::epaint::ClippedShape]| {
            shapes.iter().any(|shape| {
                matches!(
                    &shape.shape, Shape::Text(text) if text.galley.job.text.contains('：')
                )
            })
        };
        frame(&mut interaction, None, 0.0);
        frame(&mut interaction, None, 3.2);
        let automatic = frame(&mut interaction, None, 3.5);
        let blank = frame(&mut interaction, Some(pos2(20.0, 20.0)), 3.6);
        assert!(highlighted_radius(&automatic).unwrap() > 70.0);
        assert_eq!(highlighted_radius(&blank), highlighted_radius(&automatic));
        assert!(!has_tooltip(&blank));

        frame(&mut interaction, Some(pos2(158.0, 107.0)), 8.0);
        let hover = frame(&mut interaction, Some(pos2(158.0, 107.0)), 8.3);
        assert!(highlighted_radius(&hover).unwrap() < 70.0);
        assert!(has_tooltip(&hover));
        let blank = frame(&mut interaction, Some(pos2(20.0, 20.0)), 8.4);
        assert_eq!(highlighted_radius(&blank), highlighted_radius(&hover));
        assert!(!has_tooltip(&blank));
    }

    #[test]
    fn waterball_shapes_clip_the_wave_to_their_reference_bounds() {
        for shape in [
            WaterShape::RoundRect,
            WaterShape::Triangle,
            WaterShape::Diamond,
            WaterShape::Container,
        ] {
            let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 400.0,
                        ref_height: 260.0,
                        water_shape: shape,
                        water_background_color: 0xff00_00ff,
                        water_outline_width: 2.0,
                        water_outline_distance: 8.0,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
            let mesh = shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Mesh(mesh) => Some(mesh),
                    _ => None,
                })
                .expect("water wave mesh");
            let bounds = if shape == WaterShape::Container {
                Rect::from_min_max(pos2(9.0, 9.0), pos2(391.0, 251.0))
            } else {
                Rect::from_center_size(pos2(200.0, 130.0), Vec2::splat(216.0))
            };
            for vertex in &mesh.vertices {
                let dx = (vertex.pos.x - bounds.center().x).abs() / (bounds.width() * 0.5);
                let (top, bottom) = match shape {
                    WaterShape::Triangle => (bounds.top() + dx * bounds.height(), bounds.bottom()),
                    WaterShape::Diamond => {
                        let extent = bounds.height() * 0.5 * (1.0 - dx);
                        (bounds.center().y - extent, bounds.center().y + extent)
                    }
                    _ => (bounds.top(), bounds.bottom()),
                };
                assert!(vertex.pos.y >= top - 0.1 && vertex.pos.y <= bottom + 0.1);
            }
            if shape == WaterShape::RoundRect {
                assert!(shapes.iter().any(|item| matches!(
                    &item.shape,
                    Shape::Rect(rect) if rect.fill == Color32::RED && rect.corner_radius.nw > 0
                )));
            }
            if shape == WaterShape::Container {
                assert!(mesh.vertices.iter().any(|vertex| vertex.pos.x < 10.0));
                assert!(mesh.vertices.iter().any(|vertex| vertex.pos.x > 390.0));
            }
        }
    }

    #[test]
    fn waterball_pin_and_arrow_clip_background_and_wave_to_their_outline() {
        let center = pos2(187.5, 116.0);
        let side = 232.0 * 0.9 - 2.0;
        let top = center.y - side * 0.5;
        let bottom = center.y + side * 0.5;
        for shape in [WaterShape::Pin, WaterShape::Arrow] {
            let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 375.0,
                        ref_height: 232.0,
                        water_shape: shape,
                        water_background_color: 0xff00_00ff,
                        water_border_color: 0x00ff_00ff,
                        water_border_width: 2.0,
                        water_outline_width: 2.0,
                        water_outline_distance: 0.0,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot_at(&snapshot, None, 0.0, None, vec2(375.0, 232.0));
            let meshes = shapes
                .iter()
                .filter_map(|item| match &item.shape {
                    Shape::Mesh(mesh) if !mesh.vertices.is_empty() => Some(mesh),
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert_eq!(meshes.len(), 2, "background and wave for {shape:?}");
            assert!(meshes[0].vertices.iter().all(|v| v.color == Color32::RED));
            for mesh in meshes {
                for vertex in &mesh.vertices {
                    let dx = (vertex.pos.x - center.x).abs();
                    if shape == WaterShape::Arrow {
                        let ratio = dx / (side * 2.0 / 3.0);
                        assert!(ratio <= 1.001);
                        assert!(vertex.pos.y >= top + ratio * side - 0.1);
                        assert!(vertex.pos.y <= top + (0.75 + ratio * 0.25) * side + 0.1);
                    } else {
                        assert!(dx <= side * 0.3 + 0.1);
                        assert!(vertex.pos.y >= top - 0.1 && vertex.pos.y <= bottom + 0.1);
                    }
                }
                if shape == WaterShape::Arrow {
                    assert!(
                        mesh.vertices
                            .iter()
                            .any(|v| v.pos.x < center.x - side * 0.6)
                    );
                    assert!(
                        mesh.vertices
                            .iter()
                            .any(|v| v.pos.x > center.x + side * 0.6)
                    );
                } else {
                    assert!(mesh.vertices.iter().any(|v| v.pos.y > bottom - 1.0));
                }
            }
            assert!(shapes.iter().any(|item| matches!(
                &item.shape,
                Shape::Path(path)
                    if path.stroke.color == egui::epaint::ColorMode::Solid(Color32::GREEN)
            )));
            if shape == WaterShape::Pin {
                assert!(shapes.iter().any(|item| matches!(
                    &item.shape,
                    Shape::Path(path)
                        if path.stroke.color == egui::epaint::ColorMode::Solid(Color32::GREEN)
                            && item.clip_rect.bottom() <= bottom + 1.1
                )));
            }
        }
    }

    #[test]
    fn waterball_sanitizes_non_finite_and_extreme_elapsed_and_values_across_all_shapes() {
        let all_shapes = [
            WaterShape::Circle,
            WaterShape::Rectangle,
            WaterShape::RoundRect,
            WaterShape::Triangle,
            WaterShape::Diamond,
            WaterShape::Container,
            WaterShape::Pin,
            WaterShape::Arrow,
        ];
        for shape in all_shapes {
            for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e308] {
                let snapshot = build_chart(L::Waterball, &[("水位", &[value], None)], |builder| {
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            ref_width: 400.0,
                            ref_height: 260.0,
                            animate: true,
                            water_shape: shape,
                            water_background_color: 0xff00_00ff,
                            water_amplitude: f32::NAN,
                            water_wavelength: f32::INFINITY,
                            ..Default::default()
                        },
                    )
                });
                for elapsed in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e308] {
                    let (shapes, _) =
                        render_snapshot_at(&snapshot, None, elapsed, None, vec2(400.0, 260.0));
                    for item in &shapes {
                        if let Shape::Mesh(mesh) = &item.shape {
                            for vertex in &mesh.vertices {
                                assert!(
                                    vertex.pos.x.is_finite() && vertex.pos.y.is_finite(),
                                    "non-finite Waterball vertex {:?} for shape={shape:?}, value={value}, elapsed={elapsed}",
                                    vertex.pos
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn waterball_custom_path_renders_without_filling_its_hole() {
        let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
            let path = builder.create_string("path://M0 0 H100 V100 H0 Z M25 25 V75 H75 V25 Z");
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    ref_width: 400.0,
                    ref_height: 260.0,
                    water_shape: WaterShape::Custom,
                    svg_path_d: Some(path),
                    water_background_color: 0xff00_00ff,
                    water_border_color: 0x00ff_00ff,
                    water_border_width: 2.0,
                    water_outline_width: 0.0,
                    ..Default::default()
                },
            )
        });
        let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
        let meshes = shapes.iter().filter_map(|item| match &item.shape {
            Shape::Mesh(mesh) if !mesh.vertices.is_empty() => Some(mesh),
            _ => None,
        });
        let point = pos2(200.0, 130.0);
        let mut count = 0;
        for mesh in meshes {
            count += 1;
            for triangle in mesh.indices.as_chunks::<3>().0 {
                let [a, b, c] = [
                    mesh.vertices[triangle[0] as usize].pos,
                    mesh.vertices[triangle[1] as usize].pos,
                    mesh.vertices[triangle[2] as usize].pos,
                ];
                let cross = |a: Pos2, b: Pos2, p: Pos2| {
                    (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
                };
                let sides = [cross(a, b, point), cross(b, c, point), cross(c, a, point)];
                assert!(
                    !(sides.iter().all(|side| *side > 0.001)
                        || sides.iter().all(|side| *side < -0.001)),
                    "a water triangle must not cover the path's hole"
                );
            }
        }
        assert_eq!(count, 2, "background and wave meshes");
        assert_eq!(
            shapes
                .iter()
                .filter(|item| matches!(
                    &item.shape,
                    Shape::Path(path)
                        if path.stroke.color == egui::epaint::ColorMode::Solid(Color32::GREEN)
                ))
                .count(),
            2,
            "both SVG contours receive a border"
        );
    }

    #[test]
    fn waterball_container_offsets_the_label_by_the_outline_inset() {
        for (shape, expected) in [
            (WaterShape::Container, pos2(187.0, 117.0)),
            (WaterShape::Rectangle, pos2(200.0, 130.0)),
        ] {
            let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 400.0,
                        ref_height: 260.0,
                        water_shape: shape,
                        water_outline_width: 10.0,
                        water_outline_distance: 8.0,
                        labels: true,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
            let text_center = shapes.iter().find_map(|item| match &item.shape {
                Shape::Text(text) if text.galley.job.text == "50%" => {
                    Some(Rect::from_min_size(text.pos, text.galley.size()).center())
                }
                _ => None,
            });
            let text_center = text_center.expect("water level label");
            assert!(text_center.distance(expected) < 0.1);
        }
    }

    #[test]
    fn waterball_background_and_border_enclose_the_wave() {
        for rectangular in [false, true] {
            let snapshot = build_chart(L::Waterball, &[("苹果", &[50.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 400.0,
                        ref_height: 260.0,
                        water_rect: rectangular,
                        water_background_color: 0xff00_00ff,
                        water_border_color: 0x00ff_00ff,
                        water_border_width: 10.0,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
            let background = shapes.iter().position(|shape| match &shape.shape {
                Shape::Rect(rect) if rectangular => rect.fill == Color32::RED,
                Shape::Circle(circle) if !rectangular => circle.fill == Color32::RED,
                _ => false,
            });
            let wave = shapes
                .iter()
                .position(|shape| matches!(&shape.shape, Shape::Mesh(_)));
            let border = shapes.iter().position(|shape| match &shape.shape {
                Shape::Rect(rect) if rectangular => {
                    rect.stroke.color == Color32::GREEN && rect.stroke.width == 10.0
                }
                Shape::Circle(circle) if !rectangular => {
                    circle.stroke.color == Color32::GREEN && circle.stroke.width == 10.0
                }
                _ => false,
            });
            assert!(
                background.is_some() && background < wave && wave < border,
                "rectangular={rectangular}, background={background:?}, wave={wave:?}, border={border:?}"
            );
        }
    }

    fn treemap_test_frame(
        chart: &Chart,
        interaction: &mut ChartInteraction,
        pointer: Option<Pos2>,
        elapsed: f64,
    ) -> Vec<egui::epaint::ClippedShape> {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(321.0, 200.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        draw_interactive(
            &ctx.layer_painter(egui::LayerId::background()),
            chart,
            rect,
            ChartPointer {
                position: pointer,
                ..Default::default()
            },
            interaction,
            ChartTime {
                elapsed,
                unix_seconds: elapsed,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        frame.shapes
    }

    #[test]
    fn treemap_hover_animates_and_tooltip_flips_at_canvas_edges() {
        let snapshot = build_chart(
            L::Treemap,
            &[("A", &[100.0], None), ("B", &[50.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 321.0,
                        ref_height: 200.0,
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&snapshot).unwrap();
        let mut interaction = ChartInteraction::default();
        treemap_test_frame(&chart, &mut interaction, None, 0.0);
        let point = pos2(70.0, 70.0);
        let start = treemap_test_frame(&chart, &mut interaction, Some(point), 1.0);
        assert!(interaction.is_animating());
        let middle = treemap_test_frame(&chart, &mut interaction, Some(point), 1.15);
        let end = treemap_test_frame(&chart, &mut interaction, Some(point), 1.31);
        assert!(!interaction.is_animating());
        let green = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Rect(rect)
                        if rect.rect.contains(point) && rect.fill != Color32::TRANSPARENT =>
                    {
                        Some(rect.fill.to_srgba_unmultiplied()[1])
                    }
                    _ => None,
                })
                .expect("hovered tile")
        };
        assert!(green(&start) < green(&middle));
        assert!(green(&middle) < green(&end));
        assert!(end.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "A：100"
        )));

        let edge = pos2(270.0, 160.0);
        let shapes = treemap_test_frame(&chart, &mut interaction, Some(edge), 2.0);
        let popup = shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect)
                    if rect.fill == Color32::from_rgba_unmultiplied(20, 31, 48, 242) =>
                {
                    Some(rect.rect)
                }
                _ => None,
            })
            .expect("tooltip background");
        assert!(popup.right() < edge.x && popup.bottom() < edge.y);
        assert_eq!(interaction.last_hit().unwrap().category, "B");
    }

    #[test]
    fn treemap_tooltip_truncates_percent_before_applying_decimal_format() {
        let snapshot = build_chart(
            L::Treemap,
            &[("A", &[100.0], None), ("B", &[50.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 321.0,
                        ref_height: 200.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).unwrap();
        let mut tooltip = crate::model::CategoryStyle::radar_tooltip(&chart.style);
        tooltip.tooltip_formats[0] = crate::AxisValueFormat::Percent;
        tooltip.tooltip_decimals = Some(2);
        tooltip.tooltip_pad_zeros = true;
        chart.style.category_options = Some(tooltip);
        let mut interaction = ChartInteraction::default();
        let shapes = treemap_test_frame(&chart, &mut interaction, Some(pos2(70.0, 70.0)), 0.0);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(item) if item.galley.job.text == "A：66.00%"
        )));
    }

    #[test]
    fn waffle_tooltip_uses_category_color_and_independent_number_format() {
        let snapshot = build_chart(L::Waffle, &[("示例1", &[1200.5], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    ref_width: 466.0,
                    ref_height: 290.0,
                    waffle_auto_grid: true,
                    waffle_column_major: true,
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&snapshot).unwrap();
        let mut tooltip = crate::model::CategoryStyle::radar_tooltip(&chart.style);
        tooltip.tooltip_decimals = Some(2);
        tooltip.tooltip_pad_zeros = true;
        tooltip.tooltip_comma = true;
        chart.style.category_options = Some(tooltip);
        let mut interaction = ChartInteraction::default();
        let shapes = funnel_test_frame(&chart, &mut interaction, Some(pos2(68.0, 62.0)), 0.0);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "示例1：1,200.50"
        )));
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Circle(circle) if circle.fill == color(0x38a2_f4ff)
        )));
        assert_eq!(interaction.last_hit().unwrap().category, "示例1");

        chart.style.category_options.as_mut().unwrap().tooltip_icon = false;
        let shapes = funnel_test_frame(&chart, &mut interaction, Some(pos2(68.0, 62.0)), 0.0);
        assert!(
            !shapes
                .iter()
                .any(|shape| matches!(shape.shape, Shape::Circle(_)))
        );
    }

    #[test]
    fn waffle_tooltip_formats_the_category_share_as_a_percentage() {
        let snapshot = build_chart(
            L::Waffle,
            &[("A", &[100.0], None), ("B", &[50.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 466.0,
                        ref_height: 290.0,
                        waffle_auto_grid: true,
                        waffle_column_major: true,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).unwrap();
        let mut tooltip = crate::model::CategoryStyle::radar_tooltip(&chart.style);
        tooltip.tooltip_formats[0] = crate::AxisValueFormat::Percent;
        tooltip.tooltip_decimals = Some(2);
        tooltip.tooltip_pad_zeros = true;
        chart.style.category_options = Some(tooltip);
        let mut interaction = ChartInteraction::default();
        let shapes = funnel_test_frame(&chart, &mut interaction, Some(pos2(68.0, 62.0)), 0.0);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(item) if item.galley.job.text == "A：66.67%"
        )));
    }

    #[test]
    fn waffle_reference_legend_does_not_filter_but_legacy_grid_still_can() {
        for auto in [true, false] {
            let snapshot = build_chart(L::Waffle, &[("A", &[100.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        legend: true,
                        legend_marker: LegendMarker::Rect,
                        legend_marker_size: 18.0,
                        waffle_auto_grid: auto,
                        ..Default::default()
                    },
                )
            });
            let chart = decode_chart(&snapshot).unwrap();
            let mut interaction = ChartInteraction::default();
            let initial = funnel_test_frame(&chart, &mut interaction, None, 0.0);
            let marker = initial
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Rect(rect) if rect.rect.width() == 18.0 && rect.rect.top() < 35.0 => {
                        Some(rect.rect.center())
                    }
                    _ => None,
                })
                .expect("legend marker");
            let ctx = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer {
                    position: Some(marker),
                    pressed: true,
                    ..Default::default()
                },
                &mut interaction,
                ChartTime {
                    elapsed: 0.0,
                    unix_seconds: 0.0,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            assert_eq!(interaction.hidden, if auto { 0 } else { 1 });
        }
    }

    #[test]
    fn waffle_cells_have_the_reference_square_outline() {
        let snapshot = build_chart(L::Waffle, &[("A", &[100.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    heatmap_cols: 10,
                    heatmap_rows: 5,
                    waffle_column_major: true,
                    waffle_corner_radius: 0.0,
                    ..Default::default()
                },
            )
        });
        let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Rect(rect)
                if rect.corner_radius == egui::CornerRadius::ZERO
                    && rect.stroke.color == Color32::from_rgb(169, 177, 201)
                    && rect.stroke_kind == egui::StrokeKind::Middle
        )));
    }

    #[test]
    fn waffle_auto_grid_tracks_reference_size_padding_and_legend() {
        for (size, legend, position, left_padding, expected_count, first) in [
            (
                13.0,
                true,
                LegendPosition::TopCenter,
                50.0,
                55,
                pos2(61.5, 82.5),
            ),
            (
                20.0,
                true,
                LegendPosition::TopCenter,
                50.0,
                36,
                pos2(63.0, 85.0),
            ),
            (
                30.0,
                true,
                LegendPosition::TopCenter,
                50.0,
                21,
                pos2(68.0, 90.0),
            ),
            (
                30.0,
                true,
                LegendPosition::TopCenter,
                100.0,
                18,
                pos2(118.0, 90.0),
            ),
            (
                30.0,
                false,
                LegendPosition::TopCenter,
                100.0,
                24,
                pos2(118.0, 55.0),
            ),
            (
                20.0,
                true,
                LegendPosition::BottomCenter,
                50.0,
                36,
                pos2(63.0, 65.0),
            ),
            (
                20.0,
                true,
                LegendPosition::Left,
                50.0,
                35,
                pos2(133.0, 55.0),
            ),
            (
                20.0,
                true,
                LegendPosition::Right,
                50.0,
                35,
                pos2(73.0, 55.0),
            ),
        ] {
            let snapshot = build_chart(L::Waffle, &[("A", &[859.0], None)], |builder| {
                let padding = builder.create_vector(&[40.0_f32, 50.0, 40.0, left_padding]);
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        padding: Some(padding),
                        legend,
                        legend_position: position,
                        waffle_column_major: true,
                        waffle_auto_grid: true,
                        waffle_size: size,
                        waffle_item_gap: 20.0,
                        waffle_corner_radius: 0.0,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot_at(&snapshot, None, 0.0, None, vec2(466.0, 290.0));
            let cells = shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Rect(rect) if rect.stroke.color == Color32::from_rgb(169, 177, 201) => {
                        Some(rect.rect)
                    }
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert_eq!(
                cells.len(),
                expected_count,
                "size={size}, legend={legend}, position={position:?}"
            );
            assert_eq!(cells[0].min, first);
            assert_eq!(cells[0].size(), Vec2::splat(size));
        }
    }

    #[test]
    fn waffle_legend_spacing_matches_reference_at_sides_and_bottom() {
        for position in [
            LegendPosition::Left,
            LegendPosition::Right,
            LegendPosition::BottomCenter,
        ] {
            let rows = [
                ("A", &[10.0][..], None),
                ("B", &[10.0][..], None),
                ("C", &[10.0][..], None),
                ("D", &[10.0][..], None),
                ("E", &[10.0][..], None),
                ("F", &[10.0][..], None),
            ];
            let snapshot = build_chart(L::Waffle, &rows, |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        legend: true,
                        legend_position: position,
                        legend_marker: LegendMarker::Rect,
                        legend_marker_size: 18.0,
                        legend_font_size: 12.0,
                        legend_gap: 10.0,
                        waffle_auto_grid: true,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot_at(&snapshot, None, 0.0, None, vec2(466.0, 290.0));
            let markers = shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Rect(rect) if (rect.rect.width() - 18.0).abs() < 0.01 => Some(rect.rect),
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert_eq!(markers.len(), 6, "position={position:?}");
            if position == LegendPosition::BottomCenter {
                assert!((markers[0].top() - 275.0).abs() < 0.1);
            } else {
                assert!((markers[0].top() - 85.0).abs() < 0.1);
                assert!((markers[1].top() - markers[0].top() - 22.0).abs() < 0.1);
            }
        }
    }

    #[test]
    fn pie3d_projected_diameter_tracks_the_reference_layer_size() {
        for (size, expected_width) in [
            (vec2(390.0, 288.0), 216.0),
            (vec2(270.833_34, 200.0), 150.0),
        ] {
            let snapshot = build_chart(L::Pie3d, &[("A", &[100.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: size.x,
                        ref_height: size.y,
                        pie_size: 75.0,
                        pie_3d_tilt: 45.0,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot_at(&snapshot, None, 0.0, None, size);
            let fill = Color32::from_rgb(56, 162, 244);
            let mut min_x = f32::INFINITY;
            let mut max_x = f32::NEG_INFINITY;
            for shape in &shapes {
                if let Shape::Mesh(mesh) = &shape.shape {
                    for vertex in &mesh.vertices {
                        if vertex.color == fill {
                            min_x = min_x.min(vertex.pos.x);
                            max_x = max_x.max(vertex.pos.x);
                        }
                    }
                }
            }
            assert!(
                (max_x - min_x - expected_width).abs() < 1.0,
                "size={size:?}, width={}",
                max_x - min_x
            );
        }
    }

    #[test]
    fn dragging_the_category_navigator_keeps_the_selected_rows_after_release() {
        for layout in [L::Columns, L::Line] {
            let bytes = build_chart(
                layout,
                &[
                    ("First", &[10.0], None),
                    ("Second", &[20.0], None),
                    ("Third", &[30.0], None),
                    ("Fourth", &[40.0], None),
                ],
                |builder| {
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            show_data_zoom: true,
                            ..Default::default()
                        },
                    )
                },
            );
            let chart = decode_chart(&bytes).expect("valid chart snapshot");
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
            let track = zoom::category_track(&chart, rect, chart_scale(&chart, rect))
                .expect("chart navigator");
            let start = track.left_center();
            assert!(navigator_hit(&chart, rect, start));
            assert!(!navigator_hit(&chart, rect, rect.center()));

            let ctx = egui::Context::default();
            let mut interaction = ChartInteraction::default();
            let mut labels = |input| {
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                draw_interactive(
                    &ctx.layer_painter(egui::LayerId::background()),
                    &chart,
                    rect,
                    input,
                    &mut interaction,
                    ChartTime {
                        elapsed: 0.0,
                        unix_seconds: 0.0,
                    },
                    None,
                );
                let mut frame = ctx.end_pass();
                frame.textures_delta.clear();
                frame
                    .shapes
                    .into_iter()
                    .filter_map(|shape| {
                        if let Shape::Text(text) = shape.shape {
                            Some(text.galley.job.text.clone())
                        } else {
                            None
                        }
                    })
                    .collect::<Vec<_>>()
            };
            assert!(
                labels(ChartPointer::default())
                    .iter()
                    .any(|text| text == "First")
            );
            labels(ChartPointer {
                position: Some(start),
                origin: Some(start),
                pressed: true,
                held: true,
            });
            labels(ChartPointer {
                position: Some(track.center()),
                origin: Some(start),
                held: true,
                ..Default::default()
            });
            let remaining = labels(ChartPointer::default());
            for name in ["First", "Second"] {
                assert!(
                    !remaining.iter().any(|text| text == name),
                    "unexpected row {name}"
                );
            }
            for name in ["Third", "Fourth"] {
                assert!(
                    remaining.iter().any(|text| text == name),
                    "missing row {name}"
                );
            }
        }
    }

    fn make_test_view<'a>(c: &'a Chart, painter: &Painter, rect: Rect) -> View<'a> {
        View {
            chart: c,
            painter: painter.clone(),
            rect,
            plot: rect,
            scale: 1.0,
            font: 12.0,
            foreground: Color32::GRAY,
            pointer: None,
            input: ChartPointer::default(),
            hit: None,
            tooltip_anchor: None,
            tooltip_icon_color: None,
            last_hit: None,
            hovered_legend_series: None,
            hidden: 0,
            legend_page: 0,
            zoom: zoom::ZoomState::default(),
            zoom_rows: None,
            gantt_scroll: gantt::ScrollState::default(),
            heat_selection: special::HeatSelection::default(),
            elapsed: 0.0,
            unix_seconds: 0.0,
            textures: None,
            bar_texture: None,
        }
    }

    #[test]
    fn cartesian_tooltip_flips_above_and_left_of_the_pointer_at_canvas_edges() {
        for layout in [
            L::DualColumns,
            L::DualStacked,
            L::Line,
            L::Area,
            L::StackedArea,
            L::RangeArea,
            L::Columns,
            L::RangeColumns,
            L::Bars,
            L::StackedBars,
            L::PercentBars,
            L::RangeBars,
        ] {
            let bytes = build_chart(layout, &[("A", &[1.0], None)], |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        category_options: Some(options),
                        tooltip_background: 0x1234_56ff,
                        grouped_column_layout: layout == L::Columns,
                        ..Default::default()
                    },
                )
            });
            let chart = decode_chart(&bytes).expect("dual-axis chart");
            let context = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
            for (pointer, flips) in [(pos2(60.0, 60.0), false), (pos2(380.0, 240.0), true)] {
                context.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                let painter = context.layer_painter(egui::LayerId::background());
                let mut view = make_test_view(&chart, &painter, rect);
                view.pointer = Some(pointer);
                category::paint_tooltip(
                    &mut view,
                    chart
                        .style
                        .category_options
                        .as_ref()
                        .expect("tooltip options"),
                    pointer,
                    "A",
                    vec![("value".into(), "1048".into(), Color32::WHITE)],
                );
                let mut frame = context.end_pass();
                frame.textures_delta.clear();
                let popup = frame
                    .shapes
                    .into_iter()
                    .find_map(|shape| match shape.shape {
                        Shape::Rect(rect) if rect.fill == Color32::from_rgb(0x12, 0x34, 0x56) => {
                            Some(rect.rect)
                        }
                        _ => None,
                    })
                    .expect("tooltip background");
                if flips {
                    assert_eq!(popup.right(), pointer.x - 20.0);
                    assert_eq!(popup.bottom(), pointer.y - 20.0);
                } else {
                    assert_eq!(popup.left(), pointer.x + 20.0);
                    assert_eq!(popup.top(), pointer.y + 20.0);
                }
            }
        }
    }

    #[test]
    fn chart_hover_flips_the_actual_tooltip_near_the_bottom_right() {
        for layout in [L::Line, L::RangeColumns, L::Bars, L::RangeBars] {
            let bytes = build_chart(
                layout,
                &[("A", &[10.0, 25.0], None), ("B", &[20.0, 30.0], None)],
                |builder| {
                    let options = crate::chart_generated::CategoryOptions::create(
                        builder,
                        &CategoryOptionsArgs::default(),
                    );
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            ref_width: 400.0,
                            ref_height: 260.0,
                            tooltip_background: 0x1234_56ff,
                            category_options: Some(options),
                            ..Default::default()
                        },
                    )
                },
            );
            let mut found = false;
            for x in (300..=390).step_by(5) {
                for y in (190..=250).step_by(5) {
                    let pointer = pos2(x as f32, y as f32);
                    let (shapes, _) = render_snapshot(&bytes, Some(pointer), 0.0, None);
                    let popup = shapes.iter().find_map(|shape| match &shape.shape {
                        Shape::Rect(rect) if rect.fill == Color32::from_rgb(0x12, 0x34, 0x56) => {
                            Some(rect.rect)
                        }
                        _ => None,
                    });
                    if let Some(popup) = popup
                        && popup.right() < pointer.x
                        && popup.bottom() < pointer.y
                    {
                        found = true;
                        break;
                    }
                }
                if found {
                    break;
                }
            }
            assert!(found, "no flipped tooltip from real hover for {layout:?}");
        }
    }

    #[test]
    fn reverse_dual_scroll_uses_each_visible_window_for_its_axis_and_loop() {
        let rows = [
            ("R1", &[1048.0, 650.0, 0.25][..], None),
            ("R2", &[735.0, 650.0, 0.60][..], None),
            ("R3", &[580.0, 650.0, 0.45][..], None),
            ("R4", &[1005.0, 650.0, 0.30][..], None),
            ("R5", &[700.0, 650.0, 0.36][..], None),
        ];
        let bytes = build_chart(L::DualColumns, &rows, |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs {
                    playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                    loop_: true,
                    ..Default::default()
                },
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    ref_width: 321.0,
                    ref_height: 200.0,
                    visible_categories: 3,
                    bar_width_px: 8.0,
                    reverse_dual: true,
                    right_axis: true,
                    animate: true,
                    axis_round_y: true,
                    format_y: crate::AxisValueFormat::Percent,
                    category_options: Some(options),
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("reverse dual-axis chart");
        for _ in 0..2 {
            chart
                .series
                .push(decode_chart(&bytes).unwrap().series.remove(0));
        }
        chart.series[1].color = 0x42d3_c1ff;
        chart.series[2].color = 0xea81_46ff;
        let mut interaction = ChartInteraction::default();
        for (elapsed, categories, maximum) in [
            (1.0, ["R1", "R2", "R3"], "60%"),
            (3.6, ["R2", "R3", "R4"], "60%"),
            (5.75, ["R3", "R4", "R5"], "50%"),
            (6.1, ["R3", "R4", "R5"], "50%"),
            (8.25, ["R1", "R2", "R3"], "60%"),
            (8.6, ["R1", "R2", "R3"], "60%"),
        ] {
            let shapes = treemap_test_frame(&chart, &mut interaction, None, elapsed);
            let labels: Vec<_> = shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.as_str()),
                    _ => None,
                })
                .collect();
            for label in categories.into_iter().chain([maximum]) {
                assert!(
                    labels.contains(&label),
                    "elapsed={elapsed}, labels={labels:?}"
                );
            }
        }
        let bars = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Rect(rect)
                        if rect.fill == Color32::from_rgb(0x38, 0xa2, 0xf4)
                            && (rect.rect.width() - 8.0).abs() < 0.1 =>
                    {
                        Some(rect.rect)
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let old = bars(&treemap_test_frame(&chart, &mut interaction, None, 6.1));
        let wrap_frame = treemap_test_frame(&chart, &mut interaction, None, 8.25);
        let moving = bars(&wrap_frame);
        let new = bars(&treemap_test_frame(&chart, &mut interaction, None, 8.6));
        let first = old
            .iter()
            .min_by(|a, b| a.height().total_cmp(&b.height()))
            .unwrap();
        let find_same_height = |items: &[Rect]| {
            items
                .iter()
                .min_by(|a, b| {
                    (a.height() - first.height())
                        .abs()
                        .total_cmp(&(b.height() - first.height()).abs())
                })
                .copied()
                .unwrap()
        };
        let middle = find_same_height(&moving);
        let last = find_same_height(&new);
        assert!((middle.height() - first.height()).abs() < 0.1);
        assert!(first.center().x < middle.center().x && middle.center().x < last.center().x);
        let incoming = moving
            .iter()
            .min_by(|a, b| a.center().x.total_cmp(&b.center().x))
            .unwrap();
        let settled = new
            .iter()
            .min_by(|a, b| a.center().x.total_cmp(&b.center().x))
            .unwrap();
        assert!(incoming.height() > 0.0 && incoming.height() < settled.height());
        assert!(wrap_frame.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Rect(rect)
                if (rect.rect.width() - 8.0).abs() < 0.1
                    && (1..255).contains(&rect.fill.a())
        )));
    }

    #[test]
    fn dual_scroll_updates_the_right_axis_and_wraps_each_layout() {
        let rows = [
            ("R1", &[1048.0, 650.0, 0.25][..], None),
            ("R2", &[735.0, 650.0, 0.60][..], None),
            ("R3", &[580.0, 650.0, 0.45][..], None),
            ("R4", &[1005.0, 650.0, 0.30][..], None),
            ("R5", &[700.0, 650.0, 0.36][..], None),
        ];
        let bytes = build_chart(L::DualColumns, &rows, |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs {
                    playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                    loop_: true,
                    ..Default::default()
                },
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    ref_width: 321.0,
                    ref_height: 200.0,
                    visible_categories: 3,
                    right_axis: true,
                    animate: true,
                    axis_round_y: true,
                    format_right: crate::AxisValueFormat::Percent,
                    category_options: Some(options),
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("grouped dual-axis chart");
        for _ in 0..2 {
            chart
                .series
                .push(decode_chart(&bytes).unwrap().series.remove(0));
        }
        for layout in [L::DualColumns, L::DualStacked] {
            chart.layout = layout;
            let mut interaction = ChartInteraction::default();
            for (elapsed, expected) in [
                (6.1, ["R3", "R4", "R5", "50%"]),
                (8.25, ["R1", "R2", "R3", "60%"]),
            ] {
                let shapes = treemap_test_frame(&chart, &mut interaction, None, elapsed);
                for label in expected {
                    assert!(
                        shapes.iter().any(|shape| matches!(
                            &shape.shape, Shape::Text(text) if text.galley.job.text == label
                        )),
                        "layout={layout:?}, elapsed={elapsed}, missing {label}"
                    );
                }
            }
        }
    }

    #[test]
    fn sunburst_hover_highlights_the_child_and_reports_its_value() {
        let bytes = build_chart(L::Sunburst, &[("Root", &[1.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    tooltip: true,
                    precision: 0,
                    pie_size: 95.0,
                    inner_radius: 0.0,
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("chart");
        chart.rows[0].children.push(Row {
            label: "Node".to_owned(),
            values: vec![Some(1.0)],
            ..Default::default()
        });
        let context = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        context.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = context.layer_painter(egui::LayerId::background());
        let mut view = make_test_view(&chart, &painter, rect);
        view.pointer = Some(pos2(280.0, 100.0));
        radial::draw_sunburst(&mut view);
        assert_eq!(view.hit.as_deref(), Some("Node: 1"));
        assert_eq!(
            view.last_hit.as_ref().map(|hit| hit.category.as_str()),
            Some("Node")
        );
        let mut frame = context.end_pass();
        frame.textures_delta.clear();
        assert!(frame.shapes.iter().any(|shape| {
            match &shape.shape {
                Shape::Mesh(mesh) => mesh
                    .vertices
                    .iter()
                    .any(|vertex| vertex.color == Color32::BLUE),
                _ => false,
            }
        }));
    }

    #[test]
    fn sunburst_child_hits_keep_the_bound_or_parent_source_row() {
        let bytes = build_chart(
            L::Sunburst,
            &[("A", &[1.0], None), ("B", &[1.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        pie_size: 95.0,
                        inner_radius: 0.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("chart");
        chart.rows[0].source_indices = vec![Some(7)];
        chart.rows[1].source_indices = vec![Some(3)];
        chart.rows[1].children.push(Row {
            label: "B child".into(),
            values: vec![Some(1.0)],
            source_indices: vec![Some(9)],
            ..Default::default()
        });
        let hit = |chart: &Chart| {
            let ctx = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(egui::LayerId::background());
            let mut view = make_test_view(chart, &painter, rect);
            view.pointer = Some(pos2(120.0, 130.0));
            radial::draw_sunburst(&mut view);
            let result = view.last_hit;
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            result
        };
        let bound = hit(&chart).expect("child hit");
        assert_eq!((bound.category.as_str(), bound.data_index), ("B child", 9));
        chart.rows[1].children[0].source_indices.clear();
        let nested = hit(&chart).expect("nested child hit");
        assert_eq!(
            (nested.category.as_str(), nested.data_index),
            ("B child", 3)
        );
    }

    #[test]
    fn sunburst_entrance_expands_the_sector_and_can_be_disabled() {
        let make_chart = |animate| {
            build_chart(L::Sunburst, &[("Root", &[1.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate,
                        duration: 1.0,
                        inner_radius: 0.0,
                        pie_size: 95.0,
                        labels: false,
                        ..Default::default()
                    },
                )
            })
        };
        let animated = make_chart(true);
        let chart = decode_chart(&animated).expect("chart");
        assert!(chart.is_animated());
        let mut timeline = ChartInteraction::default();
        assert_eq!(timeline.animation_elapsed(&chart, 7.0), 0.0);
        assert_eq!(timeline.animation_elapsed(&chart, 7.5), 0.5);
        let radius = |shapes: Vec<egui::epaint::ClippedShape>| {
            shapes
                .into_iter()
                .filter_map(|item| match item.shape {
                    Shape::Mesh(mesh) => Some(
                        mesh.vertices
                            .iter()
                            .map(|vertex| vertex.pos.distance(pos2(200.0, 130.0)))
                            .fold(0.0_f32, f32::max),
                    ),
                    _ => None,
                })
                .fold(0.0_f32, f32::max)
        };
        let partial = radius(render_snapshot(&animated, None, 0.25, None).0);
        let finished = radius(render_snapshot(&animated, None, 1.0, None).0);
        let disabled = radius(render_snapshot(&make_chart(false), None, 0.0, None).0);
        assert!(partial > 0.0 && partial < finished * 0.9);
        assert!((finished - disabled).abs() < 0.01);
    }

    #[test]
    fn sunburst_entrance_tessellates_finite_vertices_with_borders() {
        let bytes = build_chart(
            L::Sunburst,
            &[("Root A", &[1.0], None), ("Root B", &[1.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        duration: 1.0,
                        inner_radius: 0.0,
                        pie_size: 95.0,
                        pie_border_width: 1.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("chart");
        chart.rows[0].children.push(crate::Row {
            label: "Child".into(),
            values: vec![Some(1.0)],
            children: vec![crate::Row {
                label: "Leaf".into(),
                values: vec![Some(1.0)],
                ..Default::default()
            }],
            ..Default::default()
        });
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
        for ratio in [1.0, 1e-12, 1e-7, 1e-3] {
            chart.rows[0].values[0] = Some(ratio);
            for elapsed in [
                0.0,
                f64::EPSILON,
                1e-9,
                1e-8,
                2e-8,
                3e-8,
                4e-8,
                5e-8,
                7e-8,
                1e-7,
                2e-7,
                5e-7,
                1e-6,
                1e-4,
                0.01,
                0.5,
            ] {
                let ctx = egui::Context::default();
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                draw_interactive(
                    &ctx.layer_painter(egui::LayerId::background()),
                    &chart,
                    rect,
                    ChartPointer::default(),
                    &mut ChartInteraction::default(),
                    ChartTime {
                        elapsed,
                        unix_seconds: elapsed,
                    },
                    None,
                );
                let mut frame = ctx.end_pass();
                frame.textures_delta.clear();
                if ratio == 1.0 && elapsed == 0.5 {
                    assert!(
                        frame
                            .shapes
                            .iter()
                            .any(|shape| matches!(shape.shape, Shape::Path(_)))
                    );
                }
                for primitive in ctx.tessellate(frame.shapes, frame.pixels_per_point) {
                    if let egui::epaint::Primitive::Mesh(mesh) = primitive.primitive {
                        assert!(
                            mesh.vertices.iter().all(|vertex| vertex.pos.is_finite()),
                            "non-finite sunburst vertex at {elapsed}s with ratio {ratio}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn theme_polarity_switches_dark_and_light_fallbacks() {
        let dark_bytes = build_chart(L::Columns, &[("Jan", &[50.0], None)], |b| {
            crate::chart_generated::ChartStyle::create(
                b,
                &ChartStyleArgs {
                    theme: ChartTheme::Dark,
                    ..Default::default()
                },
            )
        });
        let light_bytes = build_chart(L::Columns, &[("Jan", &[50.0], None)], |b| {
            crate::chart_generated::ChartStyle::create(
                b,
                &ChartStyleArgs {
                    theme: ChartTheme::Light,
                    ..Default::default()
                },
            )
        });
        let dark_chart = decode_chart(&dark_bytes).expect("dark");
        let light_chart = decode_chart(&light_bytes).expect("light");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(300.0, 200.0));
        let painter = ctx.layer_painter(egui::LayerId::background());
        let dv = make_test_view(&dark_chart, &painter, rect);
        let lv = make_test_view(&light_chart, &painter, rect);
        assert_ne!(dv.theme_ink(), lv.theme_ink());
        assert_ne!(dv.theme_grid(), lv.theme_grid());
        assert_ne!(dv.theme_tooltip_colors(), lv.theme_tooltip_colors());
        assert_ne!(dv.theme_focus_stroke(), lv.theme_focus_stroke());
    }

    #[test]
    fn matrix_tooltip_uses_the_bound_field_names_and_values() {
        let bytes = build_chart(L::RadialHeat, &[("柱状图", &[859.0], None)], |builder| {
            let x = builder.create_string("年份");
            let category = builder.create_string("组件名称");
            let value = builder.create_string("使用次数");
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    tooltip_field_x: Some(x),
                    tooltip_field_category: Some(category),
                    tooltip_field_value: Some(value),
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&bytes).expect("chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(300.0, 200.0));
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut view = make_test_view(&chart, &painter, rect);
        view.pointer = Some(rect.center());
        view.hit(rect, &chart.rows[0], 0, 859.0);
        assert_eq!(
            view.hit.as_deref(),
            Some("年份：C1\n组件名称：柱状图\n使用次数：859")
        );
    }

    #[test]
    fn color_block_tooltip_formats_numeric_fields_with_reference_options() {
        for layout in [L::RadialHeat, L::ColorBlocks] {
            let snapshot = build_chart(layout, &[("柱状图", &[789.0], None)], |builder| {
                let x = builder.create_string("年份");
                let category = builder.create_string("组件名称");
                let value = builder.create_string("使用次数");
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        tooltip_field_x: Some(x),
                        tooltip_field_category: Some(category),
                        tooltip_field_value: Some(value),
                        ..Default::default()
                    },
                )
            });
            let mut chart = decode_chart(&snapshot).expect("chart");
            chart.rows[0].column = "2022".into();
            let mut options = crate::model::CategoryStyle::radar_tooltip(&chart.style);
            options.tooltip_formats[0] = crate::AxisValueFormat::Percent;
            options.tooltip_decimals = Some(2);
            options.tooltip_pad_zeros = true;
            options.tooltip_comma = true;
            chart.style.category_options = Some(options);
            let context = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(300.0, 200.0));
            let painter = context.layer_painter(egui::LayerId::background());
            let mut view = make_test_view(&chart, &painter, rect);
            view.pointer = Some(rect.center());
            view.hit(rect, &chart.rows[0], 0, 789.0);
            assert_eq!(
                view.hit.as_deref(),
                Some("年份：2,022\n组件名称：柱状图\n使用次数：78,900.00%")
            );
        }
    }

    #[test]
    fn color_block_tooltips_use_reference_row_height_and_value_gap() {
        for layout in [L::RadialHeat, L::ColorBlocks] {
            let bytes = build_chart(layout, &[("柱状图", &[859.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        tooltip: true,
                        tooltip_field_name_size: 14.0,
                        tooltip_field_value_size: 14.0,
                        tooltip_box_padding_x: 10.0,
                        tooltip_box_padding_y: 5.0,
                        ..Default::default()
                    },
                )
            });
            let chart = decode_chart(&bytes).expect("chart");
            let context = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
            context.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = context.layer_painter(egui::LayerId::background());
            let mut view = make_test_view(&chart, &painter, rect);
            let pointer = pos2(100.0, 100.0);
            view.pointer = Some(pointer);
            view.hit(rect, &chart.rows[0], 0, 859.0);
            view.tooltip();
            let mut frame = context.end_pass();
            frame.textures_delta.clear();
            let galley = frame
                .shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(&text.galley),
                    _ => None,
                })
                .expect("tooltip text");
            assert_eq!(galley.rows.len(), 3);
            assert!(
                galley
                    .rows
                    .iter()
                    .all(|row| (row.rect().height() - 21.0).abs() < 1.0)
            );
            assert!(
                galley
                    .job
                    .sections
                    .iter()
                    .any(|section| (section.leading_space - 4.5).abs() < 0.01)
            );
            let background = frame
                .shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Rect(rect) => Some(rect.rect),
                    _ => None,
                })
                .expect("tooltip background");
            assert!((background.height() - 73.0).abs() < 1.0, "{background:?}");
            assert_eq!(background.min, pointer + vec2(20.0, 20.0));

            context.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = context.layer_painter(egui::LayerId::background());
            let mut view = make_test_view(&chart, &painter, rect);
            let edge = pos2(350.0, 270.0);
            view.pointer = Some(edge);
            view.hit(rect, &chart.rows[0], 0, 859.0);
            view.tooltip();
            let mut frame = context.end_pass();
            frame.textures_delta.clear();
            let background = frame
                .shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Rect(rect) => Some(rect.rect),
                    _ => None,
                })
                .expect("flipped tooltip background");
            assert_eq!(background.max, edge - vec2(20.0, 20.0));
        }
    }

    #[test]
    fn color_block_hover_eases_to_the_reference_highlight_and_restores() {
        for (layout, pointer) in [
            (L::RadialHeat, pos2(300.0, 145.0)),
            (L::ColorBlocks, pos2(233.0, 145.0)),
        ] {
            let snapshot = build_chart(layout, &[("A", &[100.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 466.0,
                        ref_height: 290.0,
                        tooltip: false,
                        labels: false,
                        show_x: false,
                        show_y: false,
                        ..Default::default()
                    },
                )
            });
            let chart = decode_chart(&snapshot).unwrap();
            let mut interaction = ChartInteraction::default();
            funnel_test_frame(&chart, &mut interaction, None, 0.0);
            let start = funnel_test_frame(&chart, &mut interaction, Some(pointer), 1.0);
            assert!(interaction.is_animating());
            assert_eq!(interaction.last_hit().unwrap().category, "A");
            let middle = funnel_test_frame(&chart, &mut interaction, Some(pointer), 1.15);
            let end = funnel_test_frame(&chart, &mut interaction, Some(pointer), 1.31);
            assert!(!interaction.is_animating());
            let brightness = |shapes: &[egui::epaint::ClippedShape]| {
                let fill = shapes
                    .iter()
                    .find_map(|shape| match &shape.shape {
                        Shape::Rect(rect)
                            if layout == L::ColorBlocks && rect.rect.contains(pointer) =>
                        {
                            Some(rect.fill)
                        }
                        Shape::Mesh(mesh) if layout == L::RadialHeat => {
                            mesh.vertices.first().map(|vertex| vertex.color)
                        }
                        _ => None,
                    })
                    .expect("colored cell");
                let [r, g, b, _] = fill.to_srgba_unmultiplied();
                u16::from(r) + u16::from(g) + u16::from(b)
            };
            assert!(brightness(&start) < brightness(&middle), "{layout:?}");
            assert!(brightness(&middle) < brightness(&end), "{layout:?}");
            funnel_test_frame(&chart, &mut interaction, None, 2.0);
            let restored = funnel_test_frame(&chart, &mut interaction, None, 2.31);
            assert_eq!(brightness(&restored), brightness(&start), "{layout:?}");
        }
    }

    #[test]
    fn scatter_tooltip_uses_value_field_without_category() {
        let bytes = build_chart(L::Scatter, &[("示例1", &[1048.0], None)], |builder| {
            let value = builder.create_string("销售额");
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    tooltip_field_value: Some(value),
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&bytes).expect("chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(300.0, 200.0));
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut view = make_test_view(&chart, &painter, rect);
        view.pointer = Some(rect.center());
        view.hit(rect, &chart.rows[0], 0, 1048.0);
        assert_eq!(view.hit.as_deref(), Some("销售额：1048"));
    }

    #[test]
    fn bubble_carousel_shows_values_without_emitting_pointer_hits() {
        let bytes = build_chart(
            L::Bubbles,
            &[("A", &[10.0, 5.0], None), ("B", &[20.0, 10.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        delay: 1.0,
                        row_hold: 2.0,
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        points: true,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut first = make_test_view(&chart, &painter, rect);
        first.elapsed = 1.1;
        cartesian::points(&mut first);
        assert_eq!(first.hit.as_deref(), Some("数值：10"));
        assert!(first.last_hit.is_none());
        let first_point = first.tooltip_anchor.expect("automatic tooltip anchor");

        let mut second = make_test_view(&chart, &painter, rect);
        second.elapsed = 3.1;
        cartesian::points(&mut second);
        assert_eq!(second.hit.as_deref(), Some("数值：20"));
        assert!(second.last_hit.is_none());

        let mut hovered = make_test_view(&chart, &painter, rect);
        hovered.elapsed = 3.1;
        hovered.pointer = Some(first_point);
        cartesian::points(&mut hovered);
        assert_eq!(hovered.hit.as_deref(), Some("数值：10"));
        assert_eq!(hovered.last_hit.as_ref().map(|hit| hit.data_index), Some(0));
        assert!(hovered.tooltip_anchor.is_none());

        chart.style.animate = false;
        let mut disabled = make_test_view(&chart, &painter, rect);
        disabled.elapsed = 3.1;
        cartesian::points(&mut disabled);
        assert!(disabled.hit.is_none());
        ctx.end_pass().textures_delta.clear();
    }

    #[test]
    fn time_bubble_places_dates_by_week_and_reports_the_date() {
        let bytes = build_chart(
            L::Bubbles,
            &[
                ("2022-1-10", &[1000.0, 1000.0], Some(1_641_772_800_000.0)),
                ("2022-3-20", &[652.0, 652.0], Some(1_647_734_400_000.0)),
            ],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        tooltip_icon: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        bubble_time_calendar: true,
                        points: true,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&bytes).expect("chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut view = make_test_view(&chart, &painter, rect);
        // The first date is in the first of two week slots, on Monday.
        view.pointer = Some(pos2(120.0, 244.0 - 204.0 * 1.5 / 7.0));
        time_bubble::draw(&mut view, 1.0);
        assert_eq!(view.hit.as_deref(), Some("2022-1-10：1000"));
        assert_eq!(view.last_hit.as_ref().map(|hit| hit.data_index), Some(0));
        assert!(view.tooltip_icon_color.is_some());
        ctx.end_pass().textures_delta.clear();
    }

    #[test]
    fn time_bubble_entrance_replays_when_bubble_style_changes() {
        let bytes = build_chart(
            L::Bubbles,
            &[("2022-1-10", &[1000.0], Some(1_641_772_800_000.0))],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        bubble_time_calendar: true,
                        points: true,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("chart");
        let context = egui::Context::default();
        let bounds = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
        let painter = context.layer_painter(egui::LayerId::background());
        let mut entrance = time_bubble::Entrance::default();
        let frame = |chart: &Chart, entrance: &mut time_bubble::Entrance, time| {
            let mut view = make_test_view(chart, &painter, bounds);
            view.unix_seconds = time;
            entrance.advance(&view)
        };
        assert_eq!(frame(&chart, &mut entrance, 1.0), 0.0);
        assert!(entrance.is_animating());
        assert_eq!(frame(&chart, &mut entrance, 1.2), 0.0);
        assert!((frame(&chart, &mut entrance, 1.6) - 0.5).abs() < 0.001);
        assert_eq!(frame(&chart, &mut entrance, 2.0), 1.0);
        assert!(!entrance.is_animating());
        chart.style.tooltip_field_name_size += 1.0;
        assert_eq!(frame(&chart, &mut entrance, 3.0), 1.0);
        chart.style.point_stroke_width += 1.0;
        assert_eq!(frame(&chart, &mut entrance, 4.0), 0.0);
        assert!(entrance.is_animating());
    }

    #[test]
    fn time_bubble_tooltip_draws_the_reference_spacing_and_moves_between_points() {
        let bytes = build_chart(L::Bubbles, &[("2022-6-12", &[1500.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    bubble_time_calendar: true,
                    tooltip: true,
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&bytes).expect("chart");
        let context = egui::Context::default();
        let bounds = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
        let mut transition = time_bubble::TooltipTransition::default();
        let frame = |transition: &mut time_bubble::TooltipTransition, pointer, time| {
            context.begin_pass(egui::RawInput {
                screen_rect: Some(bounds),
                ..Default::default()
            });
            let painter = context.layer_painter(egui::LayerId::background());
            let mut view = make_test_view(&chart, &painter, bounds);
            view.pointer = pointer;
            view.hit = pointer.map(|_| "2022-6-12：1500".into());
            view.tooltip_icon_color = Some(Color32::BLUE);
            view.unix_seconds = time;
            time_bubble::tooltip(&view, bounds, transition);
            let mut output = context.end_pass();
            output.textures_delta.clear();
            output.shapes
        };
        let edge = pos2(430.0, 260.0);
        assert!(frame(&mut transition, Some(edge), 0.0).is_empty());
        let shown = frame(&mut transition, Some(edge), 0.21);
        let background = shown
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) => Some(rect.rect),
                _ => None,
            })
            .expect("tooltip background");
        assert_eq!(background.max, edge - vec2(20.0, 20.0));
        assert!((background.height() - 31.0).abs() < 1.0);
        assert!(shown.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Circle(circle) if (circle.radius - 5.0).abs() < 0.01
        )));
        let galley = shown
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(&text.galley),
                _ => None,
            })
            .expect("tooltip text");
        assert!(
            galley
                .job
                .sections
                .iter()
                .any(|section| (section.leading_space - 4.5).abs() < 0.01)
        );

        let next = pos2(50.0, 80.0);
        let moving = frame(&mut transition, Some(next), 1.0);
        let start = moving
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) => Some(rect.rect.min),
                _ => None,
            })
            .expect("moving tooltip");
        assert_eq!(start, background.min);
        let middle = frame(&mut transition, Some(next), 1.1);
        let middle = middle
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) => Some(rect.rect.min),
                _ => None,
            })
            .expect("moving tooltip");
        assert!(middle.x < start.x && middle.x > next.x + 20.0);
        assert!(transition.is_animating());
    }

    #[test]
    fn area_scroll_keeps_the_full_chart_still_but_allows_hover() {
        let bytes = build_chart(
            L::Area,
            &[("A", &[10.0], None), ("B", &[20.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        legend: false,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let has_tooltip = |shapes: &[egui::epaint::ClippedShape]| {
            shapes.iter().any(|shape| match &shape.shape {
                Shape::Text(text) => text.galley.job.text.contains("系列1："),
                _ => false,
            })
        };
        let (idle, _) = render_snapshot(&bytes, None, 4.0, None);
        assert!(!has_tooltip(&idle));
        let (hover, _) = render_snapshot(&bytes, Some(pos2(125.0, 100.0)), 4.0, None);
        assert!(has_tooltip(&hover));
    }

    #[test]
    fn range_area_scroll_shows_range_and_center_value_only_on_hover() {
        let bytes = build_chart(
            L::RangeArea,
            &[("A", &[3.0, 20.0, 15.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        legend: false,
                        range_area_center_value: true,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let tooltip_text = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let (idle, _) = render_snapshot(&bytes, None, 4.0, None);
        assert!(
            !tooltip_text(&idle)
                .iter()
                .any(|text| text.contains("区间："))
        );
        let (hover, _) = render_snapshot(&bytes, Some(pos2(200.0, 100.0)), 4.0, None);
        let texts = tooltip_text(&hover);
        assert!(texts.iter().any(|text| text.contains("区间：3-20")));
        assert!(texts.iter().any(|text| text.contains("系列1：15")));
    }

    fn stacked_scroll_tooltip_snapshot(layout: L) -> Vec<u8> {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let label = builder.create_string("A");
        let values = builder.create_vector(&[10.0, 20.0]);
        let row = crate::chart_generated::ChartRow::create(
            &mut builder,
            &ChartRowArgs {
                label: Some(label),
                values: Some(values),
                ..Default::default()
            },
        );
        let rows = builder.create_vector(&[row]);
        let mut series = Vec::new();
        for name in ["系列1", "系列2"] {
            let label = builder.create_string(name);
            series.push(crate::chart_generated::ChartSeries::create(
                &mut builder,
                &ChartSeriesArgs {
                    label: Some(label),
                    color: 0x38a2_f4ff,
                    ..Default::default()
                },
            ));
        }
        let series = builder.create_vector(&series);
        let options = crate::chart_generated::CategoryOptions::create(
            &mut builder,
            &CategoryOptionsArgs {
                playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                loop_: true,
                tooltip_decimals: 0,
                ..Default::default()
            },
        );
        let style = crate::chart_generated::ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                animate: true,
                legend: false,
                grouped_column_layout: matches!(layout, L::StackedColumns | L::PercentColumns),
                category_options: Some(options),
                ..Default::default()
            },
        );
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout,
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut builder, snapshot);
        builder.finished_data().to_vec()
    }

    #[test]
    fn stacked_scroll_tooltip_lists_top_series_first_only_on_hover() {
        let tooltip_rows = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text.contains('：') => {
                        Some(text.galley.job.text.clone())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        for layout in [L::StackedArea, L::StackedColumns] {
            let bytes = stacked_scroll_tooltip_snapshot(layout);
            let (idle, _) = render_snapshot(&bytes, None, 4.0, None);
            assert!(tooltip_rows(&idle).is_empty());
            let (hover, _) = render_snapshot(&bytes, Some(pos2(200.0, 100.0)), 4.0, None);
            let rows = tooltip_rows(&hover);
            assert_eq!(rows, ["系列2：20", "系列1：10"]);
        }
    }

    #[test]
    fn stacked_columns_automatic_axis_follows_visible_and_last_hidden_series() {
        let snapshot = build_chart(
            L::StackedColumns,
            &[
                ("A", &[1048.0, 650.0, 550.0], None),
                ("B", &[1005.0, 650.0, 654.0], None),
            ],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        grouped_column_layout: true,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&snapshot).expect("valid stacked columns");
        chart
            .series
            .extend([chart.series[0].clone(), chart.series[0].clone()]);
        let axis_text = |chart: &Chart, hidden| {
            let mut interaction = ChartInteraction {
                hidden,
                ..Default::default()
            };
            funnel_test_frame(chart, &mut interaction, None, 1.0)
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => text.galley.job.text.parse::<f64>().ok(),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let all_visible = axis_text(&chart, 0);
        assert!(all_visible.contains(&2500.0));
        let without_third = axis_text(&chart, 0b100);
        assert!(without_third.contains(&1800.0));
        let second_only = axis_text(&chart, 0b101);
        assert!(second_only.contains(&700.0));
        assert!(!second_only.contains(&800.0));
        let none_visible = axis_text(&chart, 0b111);
        assert!(none_visible.contains(&700.0));
        assert!(!none_visible.contains(&1.0));
        chart.rows[0].values[2] = Some(5000.0);
        let changed_last = axis_text(&chart, 0b111);
        assert!(changed_last.contains(&5000.0));
        chart.style.axis_interval_y = Some(250.0);
        let custom_interval = axis_text(&chart, 0b101);
        assert!(custom_interval.contains(&750.0));
        chart.style.maximum = Some(1000.0);
        let custom_maximum = axis_text(&chart, 0b111);
        assert!(custom_maximum.contains(&1000.0));
    }

    #[test]
    fn percent_stack_tooltips_use_normalized_values_in_series_order() {
        for layout in [L::PercentColumns, L::PercentBars] {
            let bytes = stacked_scroll_tooltip_snapshot(layout);
            let (hover, _) = render_snapshot(&bytes, Some(pos2(200.0, 100.0)), 4.0, None);
            let rows = hover
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text.contains('：') => {
                        Some(text.galley.job.text.clone())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert_eq!(rows, ["系列1：0", "系列2：1"]);
        }
    }

    #[test]
    fn percentage_chart_reports_a_hit_without_a_tooltip() {
        let bytes = build_chart(L::Progress, &[("数值", &[0.5], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    tooltip: true,
                    labels: true,
                    ..Default::default()
                },
            )
        });
        let (hover, interaction) = render_snapshot(&bytes, Some(pos2(200.0, 130.0)), 0.0, None);
        assert_eq!(
            interaction.last_hit.as_ref().map(|hit| hit.value),
            Some(0.5)
        );
        assert!(!hover.iter().any(|shape| matches!(
            &shape.shape,
            Shape::Text(text) if text.galley.job.text.contains("数值")
        )));
    }

    #[test]
    fn radar_direction_updates_the_polygon_before_the_markers_finish_moving() {
        let bytes = build_chart(
            L::Radar,
            &[
                ("一", &[36.0], None),
                ("二", &[40.0], None),
                ("三", &[25.0], None),
            ],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        legend: false,
                        radar_ccw: true,
                        ref_width: 400.0,
                        ref_height: 260.0,
                        ..Default::default()
                    },
                )
            },
        );
        let before = decode_chart(&bytes).expect("radar chart");
        let mut after = decode_chart(&bytes).expect("radar chart");
        after.style.radar_ccw = false;
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let render = |chart: &Chart, interaction: &mut ChartInteraction, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                chart,
                rect,
                ChartPointer::default(),
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame.shapes
        };
        let markers = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Circle(circle) if circle.fill == Color32::WHITE => Some(circle.center),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let polygon = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Mesh(mesh) => {
                        Some(mesh.vertices.iter().map(|v| v.pos).collect::<Vec<_>>())
                    }
                    _ => None,
                })
                .expect("radar polygon")
        };
        let old = render(&before, &mut interaction, 1.0);
        let start = render(&after, &mut interaction, 2.0);
        assert!(interaction.is_animating());
        let midway = render(&after, &mut interaction, 2.15);
        let end = render(&after, &mut interaction, 2.31);
        assert!(!interaction.is_animating());
        assert_eq!(markers(&old), markers(&start));
        assert_ne!(markers(&start), markers(&end));
        assert_ne!(markers(&midway), markers(&end));
        assert_eq!(polygon(&start), polygon(&end));
    }

    #[test]
    fn radar_hover_lists_only_visible_series_for_the_nearest_axis() {
        let bytes = build_chart(
            L::Radar,
            &[
                ("一", &[36.0, 30.0], None),
                ("二", &[40.0, 25.0], None),
                ("三", &[25.0, 40.0], None),
                ("四", &[30.0, 15.0], None),
                ("五", &[40.0, 20.0], None),
                ("六", &[30.0, 15.0], None),
            ],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        legend: false,
                        tooltip: true,
                        radar_ccw: true,
                        precision: 0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("radar chart");
        let mut second = decode_chart(&bytes).expect("second series");
        second.series[0].label = "系列2".into();
        chart.series.push(second.series.remove(0));
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let ctx = egui::Context::default();
        let mut interaction = ChartInteraction::default();
        let render = |interaction: &mut ChartInteraction, pointer| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer {
                    position: pointer,
                    ..Default::default()
                },
                interaction,
                ChartTime {
                    elapsed: 0.0,
                    unix_seconds: 0.0,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame
                .shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text.contains('：') => {
                        Some(text.galley.job.text.clone())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        assert!(render(&mut interaction, Some(rect.center())).is_empty());
        let pointer = Some(pos2(148.0, 100.0));
        assert_eq!(
            render(&mut interaction, pointer),
            ["系列1：40", "系列2：25"]
        );
        interaction.hidden = 1;
        assert_eq!(render(&mut interaction, pointer), ["系列2：25"]);
    }

    #[test]
    fn river_reveals_from_the_left_and_shows_axis_tooltip_on_hover() {
        let bytes = build_chart(
            L::Stream,
            &[
                ("2021/05/01", &[3.0], None),
                ("2021/05/02", &[14.0], None),
                ("2021/05/03", &[11.0], None),
            ],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                        delay: 1.0,
                        vertical_pointer: true,
                        tooltip_decimals: 0,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        legend: false,
                        tooltip_pointer_label: true,
                        river_top: 10.0,
                        river_bottom: 10.0,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let mesh_right = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter(|shape| matches!(shape.shape, Shape::Mesh(_)))
                .map(|shape| shape.clip_rect.right())
                .fold(0.0, f32::max)
        };
        let (entering, _) = render_snapshot(&bytes, None, 0.25, None);
        let (idle, _) = render_snapshot(&bytes, None, 4.0, None);
        assert!(mesh_right(&entering) < mesh_right(&idle));
        let tooltip_rows = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        assert!(
            !tooltip_rows(&idle)
                .iter()
                .any(|text| text.contains("系列1："))
        );
        let (hover, _) = render_snapshot(&bytes, Some(pos2(200.0, 100.0)), 4.0, None);
        let texts = tooltip_rows(&hover);
        assert!(texts.iter().any(|text| text == "系列1：14"));
        assert!(texts.iter().any(|text| text == "2021-05-02 00:00:00"));
    }

    #[test]
    fn river_entrance_is_independent_of_playback_and_finishes_once() {
        let chart = |animate, delay| {
            build_chart(
                L::Stream,
                &[("day1", &[3.0], None), ("day2", &[14.0], None)],
                |builder| {
                    let options = crate::chart_generated::CategoryOptions::create(
                        builder,
                        &CategoryOptionsArgs {
                            delay,
                            ..Default::default()
                        },
                    );
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            animate,
                            legend: false,
                            category_options: Some(options),
                            ..Default::default()
                        },
                    )
                },
            )
        };
        let normal = chart(true, 1.0);
        let disabled = chart(false, 5.0);
        let clip = |bytes: &[u8], elapsed| {
            let (shapes, interaction) = render_snapshot(bytes, None, elapsed, None);
            let right = shapes
                .iter()
                .filter(|shape| matches!(shape.shape, Shape::Mesh(_)))
                .map(|shape| shape.clip_rect.right())
                .fold(0.0, f32::max);
            (right, interaction.is_animating())
        };
        for elapsed in [0.25, 0.5, 0.75] {
            let (expected, _) = clip(&normal, elapsed);
            let (actual, pending) = clip(&disabled, elapsed);
            assert!((actual - expected).abs() < 0.01);
            assert!(pending);
        }
        let (full, pending) = clip(&disabled, 1.0);
        assert!(full > clip(&disabled, 0.75).0);
        assert!(!pending);

        let current = decode_chart(&disabled).expect("river chart");
        let mut next = decode_chart(&disabled).expect("river chart");
        assert!(!current.is_animated());
        let mut timeline = ChartInteraction::default();
        assert_eq!(timeline.animation_elapsed(&current, 5.0), 0.0);
        assert_eq!(timeline.animation_elapsed(&current, 5.5), 0.5);
        assert!(!current.river_entrance_changed(&next));
        next.style.river_top += 1.0;
        assert!(current.river_entrance_changed(&next));
    }

    #[test]
    fn sankey_reveals_linearly_and_restarts_only_when_its_graph_changes() {
        let bytes = build_chart(L::Sankey, &[("edge", &[100.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    animate: true,
                    labels: false,
                    ref_width: 400.0,
                    ref_height: 260.0,
                    ..Default::default()
                },
            )
        });
        let chart = decode_chart(&bytes).expect("sankey chart");
        assert!(chart.is_animated());
        let mut timeline = ChartInteraction::default();
        assert_eq!(timeline.animation_elapsed(&chart, 5.0), 0.0);
        assert_eq!(timeline.animation_elapsed(&chart, 5.5), 0.5);
        let mesh_clip = |elapsed| {
            render_snapshot(&bytes, None, elapsed, None)
                .0
                .iter()
                .filter(|shape| matches!(shape.shape, Shape::Mesh(_)))
                .map(|shape| shape.clip_rect.right())
                .fold(0.0_f32, f32::max)
        };
        for (elapsed, expected) in [(0.25, 105.0), (0.5, 200.0), (0.75, 295.0)] {
            assert!((mesh_clip(elapsed) - expected).abs() < 0.01);
        }
        let (_, hidden) = render_snapshot(&bytes, Some(pos2(300.0, 130.0)), 0.25, None);
        let (_, visible) = render_snapshot(&bytes, Some(pos2(300.0, 130.0)), 1.0, None);
        assert!(hidden.last_hit().is_none());
        assert!(visible.last_hit().is_some());

        let mut next = decode_chart(&bytes).expect("sankey chart");
        assert!(!chart.sankey_entrance_changed(&next));
        next.style.sankey_link_opacity = 0.61;
        assert!(chart.sankey_entrance_changed(&next));
        next.style.animate = false;
        assert!(!chart.sankey_entrance_changed(&next));
    }

    #[test]
    fn sankey_orders_links_by_node_weight_and_reports_hovered_nodes() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let mut rows = Vec::new();
        for (target, value) in [("D", 20.0), ("B", 30.0), ("C", 50.0)] {
            let source = builder.create_string("A");
            let target = builder.create_string(target);
            let values = builder.create_vector(&[value]);
            rows.push(crate::chart_generated::ChartRow::create(
                &mut builder,
                &ChartRowArgs {
                    from: Some(source),
                    to: Some(target),
                    values: Some(values),
                    ..Default::default()
                },
            ));
        }
        let rows = builder.create_vector(&rows);
        let style = crate::chart_generated::ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                labels: false,
                ..Default::default()
            },
        );
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: L::Sankey,
                rows: Some(rows),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut builder, snapshot);
        let bytes = builder.finished_data().to_vec();
        let (_, link) = render_snapshot(&bytes, Some(pos2(200.0, 50.0)), 4.0, None);
        assert_eq!(
            link.last_hit().map(|hit| hit.category.as_str()),
            Some("A -> C")
        );
        let (shapes, node) = render_snapshot(&bytes, Some(pos2(387.0, 30.0)), 4.0, None);
        assert_eq!(node.last_hit().map(|hit| hit.category.as_str()), Some("C"));
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Text(text) if text.galley.job.text == "C"
        )));
    }

    #[test]
    fn renders_all_6_3d_variants_with_m2_features() {
        for layout in [
            L::Columns3d,
            L::StackedColumns3d,
            L::Pie3d,
            L::Donut3d,
            L::Rose3d,
            L::RoseDonut3d,
        ] {
            let bytes = build_chart(
                layout,
                &[
                    ("VeryLongCategoryA", &[60.0, 20.0], None),
                    ("CategoryB", &[0.0, 35.0], None),
                    ("CategoryC", &[90.0, 40.0], None),
                ],
                |b| {
                    let b3d = crate::chart_generated::Bar3dOptions::create(
                        b,
                        &Bar3dOptionsArgs {
                            background_front: 0x1e29_3b88,
                            background_side: 0x3341_5588,
                            background_top: 0x4755_6988,
                            bar3d_radius: 4.0,
                            bar3d_shape_mode: 1,
                            bar3d_zero_removal: true,
                            ..Default::default()
                        },
                    );
                    crate::chart_generated::ChartStyle::create(
                        b,
                        &ChartStyleArgs {
                            bar3d_shape: Bar3dShape::Cylinder,
                            labels: true,
                            pie3d_background_color: 0x0f17_2aff,
                            pie3d_label_line_color: 0x94a3_b8ff,
                            pie3d_label_name_max_len: 6,
                            bar3d_options: Some(b3d),
                            ..Default::default()
                        },
                    )
                },
            );
            let (shapes, _) = render_snapshot(&bytes, Some(pos2(200.0, 130.0)), 1.0, None);
            assert!(
                !shapes.is_empty(),
                "3d variant {layout:?} emitted no shapes"
            );
        }
    }

    #[test]
    fn decorative_path_draws_without_rows_and_moves_in_svg_coordinates() {
        let bytes = build_chart(L::PathAnimation, &[], |builder| {
            let path = builder.create_string("M125,125 L375,125 L375,375 L125,375 Z");
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    svg_path_d: Some(path),
                    path_svg_viewbox: true,
                    path_closed: true,
                    path_line_color: 0x00a1_ffff,
                    path_line_width: 3.0,
                    path_marker_color: 0xfffc_d3ff,
                    path_trail: true,
                    path_show_marker: true,
                    path_trail_width: 7.0,
                    path_trail_length: 60.0,
                    path_loop: true,
                    animate: true,
                    duration: 5.0,
                    ..Default::default()
                },
            )
        });
        let inspect = |elapsed| {
            let (shapes, _) = render_snapshot(&bytes, None, elapsed, None);
            assert!(
                !shapes
                    .iter()
                    .any(|shape| matches!(shape.shape, Shape::Text(_)))
            );
            let path = shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Path(path) if path.points.len() == 5 => Some(path.points.clone()),
                    _ => None,
                })
                .expect("square path");
            let trail = shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::LineSegment { points, .. } => Some(*points),
                    _ => None,
                })
                .expect("moving trail");
            (path, trail)
        };
        let (path, start) = inspect(0.0);
        assert_eq!(
            path,
            vec![
                pos2(135.0, 65.0),
                pos2(265.0, 65.0),
                pos2(265.0, 195.0),
                pos2(135.0, 195.0),
                pos2(135.0, 65.0)
            ]
        );
        assert!(start[0].distance(pos2(135.0, 65.0)) < 0.01);
        assert!(start[1].distance(pos2(166.2, 65.0)) < 0.01);
        let (_, quarter) = inspect(1.25);
        assert!(quarter[0].distance(pos2(265.0, 65.0)) < 0.01);
        assert!(quarter[1].distance(pos2(265.0, 96.2)) < 0.01);
        assert_eq!(inspect(5.0).1, start);
    }

    #[test]
    fn rain_axis_hover_reports_both_series_away_from_the_lines() {
        let bytes = build_chart(
            L::Rain,
            &[
                ("1:00", &[0.69, 0.1], None),
                ("11:00", &[35.74, 2.2], None),
                ("20:00", &[325.0, 3.2], None),
            ],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        axis_trigger: true,
                        tooltip_decimals: 0,
                        tooltip_right_decimals: 2,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        right_axis: true,
                        right_axis_start: 2,
                        right_inverse: true,
                        axis_round_y: true,
                        boundary_gap: false,
                        tooltip: true,
                        legend: false,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("rain chart");
        let mut second = decode_chart(&bytes).expect("second series");
        chart.series[0].label = "流量".into();
        second.series[0].label = "降水量".into();
        chart.series.push(second.series.remove(0));
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut interaction = ChartInteraction::default();
        draw_interactive(
            &ctx.layer_painter(egui::LayerId::background()),
            &chart,
            rect,
            ChartPointer {
                position: Some(pos2(200.0, 80.0)),
                ..Default::default()
            },
            &mut interaction,
            ChartTime {
                elapsed: 2.0,
                unix_seconds: 2.0,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        let labels: Vec<_> = frame
            .shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        assert!(labels.iter().any(|label| label.contains("流量：36")));
        assert!(labels.iter().any(|label| label.contains("降水量：2.2")));
        assert_eq!(interaction.last_hit().map(|hit| hit.data_index), Some(1));
        frame.textures_delta.clear();
    }

    #[test]
    fn range_column_hover_uses_the_matching_row_color_and_plot_bounds() {
        let bytes = build_chart(
            L::RangeColumns,
            &[("A", &[76.0, 100.0], None), ("B", &[38.0, 129.0], None)],
            |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        playback: crate::chart_generated::CategoryPlaybackMode::Scroll,
                        axis_trigger: true,
                        tooltip_decimals: 0,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        animate: true,
                        tooltip: true,
                        palette_cycle: true,
                        show_y_label: false,
                        bar_width_px: 10.0,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let (idle, _) = render_snapshot(&bytes, None, 3.2, None);
        assert!(!idle.iter().any(|shape| matches!(&shape.shape,
            Shape::Text(text) if text.galley.job.text.contains('：')
        )));
        let mut chart = decode_chart(&bytes).expect("range chart");
        chart.rows[0].color = 0xbbf4_83ff;
        chart.rows[1].color = 0x47c5_eeff;
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut interaction = ChartInteraction::default();
        draw_interactive(
            &ctx.layer_painter(egui::LayerId::background()),
            &chart,
            rect,
            ChartPointer {
                position: Some(pos2(331.5, 150.0)),
                ..Default::default()
            },
            &mut interaction,
            ChartTime {
                elapsed: 1.0,
                unix_seconds: 1.0,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        assert!(frame.shapes.iter().any(|shape| match &shape.shape {
            Shape::Rect(rect) => {
                rect.fill == color(0xbbf4_83ff) && (rect.rect.center().x - 118.5).abs() < 0.1
            }
            _ => false,
        }));
        assert!(frame.shapes.iter().any(|shape| match &shape.shape {
            Shape::Circle(circle) => circle.fill == color(0x47c5_eeff),
            _ => false,
        }));
        assert!(frame.shapes.iter().any(|shape| match &shape.shape {
            Shape::Text(text) => text.galley.job.text == "B：38-129",
            _ => false,
        }));
        frame.textures_delta.clear();
    }

    #[test]
    fn renders_all_16_categories_and_svg_path_d() {
        let parsed = cartesian::parse_svg_path_d(
            "M 10 10 L 90 10 H 110 V 50 C 110 80 60 90 40 70 S 10 80 10 50 Q 5 30 20 20 T 30 15 A 15 15 0 0 1 10 10 Z",
        );
        assert!(
            parsed.len() >= 20,
            "expected flattened bezier/arc points, got {}",
            parsed.len()
        );

        let layouts = [
            L::Columns,
            L::Line,
            L::Pie,
            L::Scatter,
            L::ConnectedBubbles,
            L::Radar,
            L::Gauge,
            L::Funnel,
            L::Heat,
            L::Waterball,
            L::Jade,
            L::RacingBars,
            L::Progress,
            L::Treemap,
            L::Sankey,
            L::Gantt,
            L::BoxPlot,
            L::Bullet,
            L::PathAnimation,
        ];
        for layout in layouts {
            let rows: Vec<(&str, &[f64], Option<f64>)> = match layout {
                L::BoxPlot => vec![("B1", &[10.0, 20.0, 30.0, 40.0, 50.0], None)],
                L::Bullet => vec![("KPI", &[70.0, 85.0, 50.0, 80.0, 100.0], None)],
                L::ConnectedBubbles => vec![
                    ("N1", &[30.0, 15.0], Some(10.0)),
                    ("N2", &[70.0, 28.0], Some(40.0)),
                ],
                _ => vec![
                    ("Item1", &[40.0, 25.0], Some(0.1)),
                    ("Item2", &[80.0, 45.0], Some(0.5)),
                    ("Item3", &[60.0, 35.0], Some(0.9)),
                ],
            };
            let bytes = build_chart(layout, &rows, |b| {
                let dec_text = b.create_string("SUM");
                let sec1 = crate::chart_generated::GaugeScaleSection::create(
                    b,
                    &GaugeScaleSectionArgs {
                        color: 0x22c5_5eff,
                        stop: 0.5,
                    },
                );
                let sec2 = crate::chart_generated::GaugeScaleSection::create(
                    b,
                    &GaugeScaleSectionArgs {
                        color: 0xef44_44ff,
                        stop: 1.0,
                    },
                );
                let gauge_sections = b.create_vector(&[sec1, sec2]);
                let svg_d = b.create_string("M0 0 L80 20 C90 70 20 90 0 40 Z");
                let cond = crate::chart_generated::ColorConditionRule::create(
                    b,
                    &ColorConditionRuleArgs {
                        series: 0,
                        op: ColorConditionOp::Gte,
                        value: 50.0,
                        color: 0xf43f_5eff,
                        ..Default::default()
                    },
                );
                let color_conditions = b.create_vector(&[cond]);
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        flow_enabled: true,
                        flow_color: 0x38bd_f8ff,
                        row_carousel: true,
                        heatmap_legend_handle_size: 130.0,
                        heatmap_legend_offset_x: 8.0,
                        heatmap_legend_offset_y: -4.0,
                        pie_ring_round: true,
                        pie_glow_blur: 6.0,
                        pie_label_inside_name: true,
                        pie_decoration_show: true,
                        pie_decoration_type: PieDecorationType::Text,
                        pie_decoration_text: Some(dec_text),
                        pie_decoration_direction: RotationDirection::Cw,
                        gauge_axis_shape: GaugeAxisShape::Round,
                        gauge_gradual: true,
                        gauge_pointer_type: GaugePointerType::Line,
                        gauge_show_percent: true,
                        gauge_sections: Some(gauge_sections),
                        svg_path_d: Some(svg_d),
                        path_line_color: 0x22d3_eeff,
                        path_line_width: 3.0,
                        graph_fill: 0x22d3_ee33,
                        graph_auto_rotation: true,
                        bar_top_shape: true,
                        bar_top_shape_type: TopShapeType::Polygon,
                        color_conditions: Some(color_conditions),
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot(&bytes, Some(pos2(190.0, 130.0)), 1.25, None);
            assert!(!shapes.is_empty(), "layout {layout:?} emitted no shapes");
        }
    }

    #[test]
    fn hit_testing_populates_last_hit_even_when_tooltip_disabled() {
        for layout in [L::Columns, L::Columns3d, L::Pie, L::Gauge] {
            let bytes = build_chart(
                layout,
                &[("Alpha", &[80.0], None), ("Beta", &[60.0], None)],
                |b| {
                    let cat = crate::chart_generated::CategoryOptions::create(
                        b,
                        &CategoryOptionsArgs::default(),
                    );
                    crate::chart_generated::ChartStyle::create(
                        b,
                        &ChartStyleArgs {
                            tooltip: false,
                            category_options: Some(cat),
                            ..Default::default()
                        },
                    )
                },
            );
            let mut found = None;
            for x in [120.0_f32, 160.0, 200.0, 240.0] {
                for y in [100.0_f32, 130.0, 160.0] {
                    let (_, interaction) = render_snapshot(&bytes, Some(pos2(x, y)), 1.0, None);
                    if let Some(hit) = interaction.last_hit() {
                        found = Some(hit.clone());
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
            assert!(
                found.is_some(),
                "expected unconditional ChartElementHit for {layout:?} with tooltip=false"
            );
        }
    }

    #[test]
    fn chart_hits_use_per_series_source_indices_and_support_legacy_rows() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let label = builder.create_string("B");
        let values = builder.create_vector(&[20.0_f64, 30.0, 40.0]);
        let source_indices = builder.create_vector(&[2_i32, 1, -1]);
        let row = crate::chart_generated::ChartRow::create(
            &mut builder,
            &ChartRowArgs {
                label: Some(label),
                values: Some(values),
                source_indices: Some(source_indices),
                ..Default::default()
            },
        );
        let rows = builder.create_vector(&[row]);
        let style =
            crate::chart_generated::ChartStyle::create(&mut builder, &ChartStyleArgs::default());
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: L::Columns,
                rows: Some(rows),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut builder, snapshot);
        let chart = decode_chart(builder.finished_data()).expect("valid chart");
        assert_eq!(chart.rows[0].source_indices, [Some(2), Some(1), None]);
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut view = make_test_view(&chart, &painter, rect);
        view.pointer = Some(rect.center());
        for (series, expected) in [(0, 2), (1, 1), (2, 9), (3, 9)] {
            view.hit_datum(rect, 9, &chart.rows[0], series, 20.0);
            assert_eq!(
                view.last_hit.as_ref().map(|hit| hit.data_index),
                Some(expected)
            );
        }
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let legacy = build_chart(L::Columns, &[("A", &[10.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(builder, &ChartStyleArgs::default())
        });
        let legacy = decode_chart(&legacy).expect("legacy chart");
        assert!(legacy.rows[0].source_indices.is_empty());
    }

    fn run_with_textures(
        bytes: &[u8],
        pointer: Option<Pos2>,
        elapsed: f64,
        keys: &[&str],
    ) -> (
        Vec<egui::epaint::ClippedShape>,
        FxHashMap<String, TextureId>,
    ) {
        let chart = decode_chart(bytes).expect("valid chart snapshot");
        let ctx = egui::Context::default();
        let mut textures = FxHashMap::default();
        let mut _owned_handles = Vec::with_capacity(keys.len());
        let mut ids = FxHashMap::default();
        for &key in keys {
            let handle = ctx.load_texture(
                key,
                egui::ColorImage::filled([16, 16], Color32::WHITE),
                egui::TextureOptions::default(),
            );
            let tex_id = handle.id();
            ids.insert(key.to_owned(), tex_id);
            textures.insert(key.to_owned(), (tex_id, [16.0, 16.0]));
            _owned_handles.push(handle);
        }
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer {
                position: pointer,
                ..Default::default()
            },
            &mut interaction,
            ChartTime {
                elapsed,
                unix_seconds: elapsed,
            },
            Some(&textures),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        (frame.shapes, ids)
    }

    #[test]
    fn radial_slices_report_series_zero_and_outer_rim_hits() {
        let slice_layouts = [
            L::Pie,
            L::Donut,
            L::Rose,
            L::RoseDonut,
            L::Pie3d,
            L::Donut3d,
            L::Rose3d,
            L::RoseDonut3d,
            L::RadialBars,
        ];
        for layout in slice_layouts {
            let bytes = build_chart(
                layout,
                &[
                    ("S0", &[30.0], None),
                    ("S1", &[35.0], None),
                    ("S2", &[35.0], None),
                ],
                |b| {
                    let cat = crate::chart_generated::CategoryOptions::create(
                        b,
                        &CategoryOptionsArgs::default(),
                    );
                    crate::chart_generated::ChartStyle::create(
                        b,
                        &ChartStyleArgs {
                            tooltip: false,
                            category_options: Some(cat),
                            ..Default::default()
                        },
                    )
                },
            );
            let mut hit_second_or_third = None;
            for x in (40..=360).step_by(20) {
                for y in (30..=230).step_by(20) {
                    let (_, interaction) =
                        render_snapshot(&bytes, Some(pos2(x as f32, y as f32)), 1.0, None);
                    if let Some(hit) = interaction.last_hit() {
                        assert_eq!(
                            hit.series_index, 0,
                            "radial layout {layout:?} must report series_index=0, got {:?}",
                            hit
                        );
                        if hit.data_index >= 1 {
                            hit_second_or_third = Some(hit.clone());
                        }
                    }
                }
            }
            assert!(
                hit_second_or_third.is_some(),
                "expected slice >= 1 hit for {layout:?}"
            );
        }

        // Large Pie with pie_size=150 and padding=[30,30,30,30]: outer rim at (200, 22) must hit.
        let large_pie = build_chart(
            L::Pie,
            &[
                ("S0", &[40.0], None),
                ("S1", &[30.0], None),
                ("S2", &[30.0], None),
            ],
            |b| {
                let pad = b.create_vector(&[30.0_f32, 30.0, 30.0, 30.0]);
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        tooltip: false,
                        pie_size: 150.0,
                        padding: Some(pad),
                        ..Default::default()
                    },
                )
            },
        );
        let (_, interaction) = render_snapshot(&large_pie, Some(pos2(200.0, 22.0)), 1.0, None);
        let rim_hit = interaction
            .last_hit()
            .expect("outer rim hit at (200, 22) on pieSize=150 must not be clipped by view.plot");
        assert_eq!(rim_hit.series_index, 0);
    }

    #[test]
    fn three_dimensional_pie_tooltips_name_the_hovered_slice() {
        for (layout, distance) in [
            (L::Pie3d, 50.0),
            (L::Donut3d, 50.0),
            (L::Rose3d, 50.0),
            (L::RoseDonut3d, 12.0),
        ] {
            let snapshot = build_chart(
                layout,
                &[("铅", &[130.0], None), ("铁", &[95.0], None)],
                |builder| {
                    let options = crate::chart_generated::CategoryOptions::create(
                        builder,
                        &CategoryOptionsArgs::default(),
                    );
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            ref_width: 400.0,
                            ref_height: 260.0,
                            pie_size: 75.0,
                            inner_radius: 0.3,
                            pie_3d_tilt: 45.0,
                            tooltip: true,
                            category_options: Some(options),
                            ..Default::default()
                        },
                    )
                },
            );
            for (pointer, expected) in [
                (pos2(200.0 + distance, 125.0), "铅：130"),
                (pos2(200.0 - distance, 125.0), "铁：95"),
            ] {
                let (shapes, _) = render_snapshot(&snapshot, Some(pointer), 0.0, None);
                assert!(
                    shapes.iter().any(|shape| matches!(
                        &shape.shape,
                        Shape::Text(text) if text.galley.job.text == expected
                    )),
                    "missing tooltip {expected} for {layout:?}"
                );
            }
        }
    }

    #[test]
    fn three_dimensional_slice_conditions_are_applied_from_flatbuffers() {
        for layout in [L::Pie3d, L::Donut3d, L::Rose3d, L::RoseDonut3d] {
            let snapshot = build_chart(
                layout,
                &[("A", &[30.0], None), ("B", &[50.0], None)],
                |builder| {
                    let rule = crate::chart_generated::ColorConditionRule::create(
                        builder,
                        &ColorConditionRuleArgs {
                            series: 0,
                            op: ColorConditionOp::Gt,
                            value: 40.0,
                            color: 0xf020_30ff,
                            ..Default::default()
                        },
                    );
                    let conditions = builder.create_vector(&[rule]);
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            color_conditions: Some(conditions),
                            ..Default::default()
                        },
                    )
                },
            );
            let (shapes, _) = render_snapshot(&snapshot, None, 0.0, None);
            let has_color = |color| {
                shapes.iter().any(|item| matches!(
                    &item.shape,
                    Shape::Mesh(mesh) if mesh.vertices.iter().any(|vertex| vertex.color == color)
                ))
            };
            assert!(has_color(Color32::from_rgb(0xf0, 0x20, 0x30)), "{layout:?}");
            assert!(has_color(Color32::from_rgb(0x38, 0xa2, 0xf4)), "{layout:?}");
        }
    }

    #[test]
    fn pizza_jade_and_gantt_report_series_zero_for_rows_beyond_first() {
        for layout in [L::Pizza, L::Jade, L::Gantt] {
            let rows = [
                ("R0", &[40.0][..], None),
                ("R1", &[65.0][..], None),
                ("R2", &[85.0][..], None),
            ];
            let bytes = build_chart(layout, &rows, |b| {
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        tooltip: false,
                        jade_outer_radius: if layout == L::Jade { 98.0 } else { 90.0 },
                        ..Default::default()
                    },
                )
            });
            let mut hit_later_row = None;
            let step = if layout == L::Pizza { 4 } else { 15 };
            for x in (20..=380).step_by(step) {
                for y in (20..=240).step_by(step) {
                    let (_, interaction) =
                        render_snapshot(&bytes, Some(pos2(x as f32, y as f32)), 1.0, None);
                    if let Some(hit) = interaction.last_hit() {
                        assert_eq!(
                            hit.series_index, 0,
                            "{layout:?} must report series_index=0 for row {}",
                            hit.data_index
                        );
                        if hit.data_index >= 1 {
                            hit_later_row = Some(hit.clone());
                        }
                    }
                }
            }
            assert!(
                hit_later_row.is_some(),
                "expected row >= 1 hit for {layout:?}"
            );
        }
    }

    #[test]
    fn pizza_without_values_reports_the_stable_point_radius_and_tooltip_format() {
        let rows = [("orange", &[][..], None), ("banana", &[][..], None)];
        let bytes = build_chart(L::Pizza, &rows, |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    pizza_slice_mode: true,
                    tooltip: true,
                    ref_width: 400.0,
                    ref_height: 260.0,
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("chart");
        let mut tooltip = crate::model::CategoryStyle::radar_tooltip(&chart.style);
        tooltip.tooltip_decimals = Some(2);
        tooltip.tooltip_pad_zeros = true;
        chart.style.category_options = Some(tooltip);
        chart.style.animate = true;
        assert!(
            !chart.is_animated(),
            "tooltip options must not animate a static pizza"
        );
        let ctx = egui::Context::default();
        let texture = ctx.load_texture(
            "pizza-tooltip-background",
            egui::ColorImage::filled([16, 16], Color32::WHITE),
            egui::TextureOptions::LINEAR,
        );
        let texture_id = texture.id();
        let textures = FxHashMap::from_iter([(
            "pizza-tooltip-background".to_owned(),
            (texture_id, [16.0, 16.0]),
        )]);
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let draw = |chart: &Chart, interaction: &mut ChartInteraction, time: f64, pointer| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                chart,
                rect,
                ChartPointer {
                    position: pointer,
                    ..Default::default()
                },
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                Some(&textures),
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame.shapes
        };
        let points = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Circle(circle) if circle.fill != Color32::TRANSPARENT => {
                        Some(circle.center)
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let mut interaction = ChartInteraction::default();
        let first_frame = draw(&chart, &mut interaction, 1.0, None);
        let first = points(&first_frame);
        let axis = first_frame
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Circle(circle)
                    if circle.fill == Color32::TRANSPARENT && circle.radius > 10.0 =>
                {
                    Some(circle)
                }
                _ => None,
            })
            .expect("pizza axis circle");
        let second = points(&draw(&chart, &mut interaction, 2.0, None));
        assert_eq!(first.len(), rows.len());
        assert_eq!(
            first, second,
            "pointer repaint must not reshuffle the points"
        );
        let other = points(&draw(&chart, &mut ChartInteraction::default(), 3.0, None));
        assert_ne!(first, other, "a newly mounted chart chooses a fresh layout");
        let hovered = draw(&chart, &mut interaction, 4.0, Some(first[0]));
        let hit = interaction.last_hit().expect("point is hovered");
        assert_eq!(hit.category, "orange");
        let fraction = f64::from(first[0].distance(axis.center) / axis.radius);
        assert!((hit.value - fraction).abs() < 0.000_01);
        let numeric = format!("orange：{:.2}", hit.value);
        assert!(hovered.iter().any(|shape| match &shape.shape {
            Shape::Text(text) => text.galley.job.text.contains(&numeric),
            _ => false,
        }));

        chart
            .style
            .category_options
            .as_mut()
            .unwrap()
            .tooltip_formats[0] = crate::AxisValueFormat::Percent;
        let hovered = draw(&chart, &mut interaction, 5.0, Some(first[1]));
        let hit = interaction.last_hit().expect("second point is hovered");
        assert_eq!(hit.category, "banana");
        let percent = format!("banana：{:.2}%", hit.value * 100.0);
        assert!(
            hovered.iter().any(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text.contains(&percent) => {
                    text.galley.job.sections.first().is_some_and(|section| {
                        section.format.color == Color32::from_rgb(0x38, 0xa2, 0xf4)
                    })
                }
                _ => false,
            }),
            "tooltip uses the first series color"
        );

        chart.style.category_options.as_mut().unwrap().tooltip_icon = false;
        let hovered = draw(&chart, &mut interaction, 6.0, Some(first[1]));
        assert!(
            hovered.iter().any(|shape| match &shape.shape {
                Shape::Text(text) => text.galley.job.text == percent,
                _ => false,
            }),
            "disabling the tooltip icon removes its marker"
        );

        let options = chart.style.category_options.as_mut().unwrap();
        options.tooltip_title = true;
        options.tooltip_title_color = 0x1234_56ff;
        options.tooltip_title_size = 19.0;
        options.tooltip_icon = true;
        let hovered = draw(&chart, &mut interaction, 7.0, Some(first[1]));
        assert!(
            hovered.iter().any(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == format!("banana\n● {percent}") => {
                    text.galley.job.sections.first().is_some_and(|section| {
                        section.format.color == Color32::from_rgb(0x12, 0x34, 0x56)
                            && (section.format.font_id.size - 19.0).abs() < f32::EPSILON
                    })
                }
                _ => false,
            }),
            "the enabled tooltip title uses its own color and font size"
        );

        chart.style.tooltip_box_radius = 8.0;
        let options = chart.style.category_options.as_mut().unwrap();
        options.tooltip_background_image_key = "pizza-tooltip-background".to_owned();
        let hovered = draw(&chart, &mut interaction, 8.0, Some(first[1]));
        assert!(
            hovered.iter().any(|shape| match &shape.shape {
                Shape::Rect(background) => background.brush.as_ref().is_some_and(|brush| {
                    brush.fill_texture_id == texture_id
                        && brush.uv == Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0))
                        && background.corner_radius.nw == 8
                        && background.fill == Color32::WHITE
                }),
                _ => false,
            }),
            "the tooltip stretches the selected image inside its rounded bounds"
        );
    }

    #[test]
    fn boxplot_carousel_and_hover_show_all_five_statistics() {
        let rows = [
            ("value1", &[740.0, 760.0, 850.0, 940.0, 980.0][..], None),
            ("value2", &[800.0, 870.0, 960.0, 1030.0, 1100.0][..], None),
        ];
        let bytes = build_chart(L::BoxPlot, &rows, |builder| {
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs {
                    delay: 1.0,
                    row_hold: 2.0,
                    loop_: true,
                    tooltip_icon: false,
                    ..Default::default()
                },
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    tooltip: true,
                    animate: true,
                    axis_round_y: true,
                    ref_width: 400.0,
                    ref_height: 260.0,
                    category_options: Some(options),
                    ..Default::default()
                },
            )
        });
        let text = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(value) => Some(value.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let (before, _) = render_snapshot(&bytes, None, 0.5, None);
        let tick_text = text(&before);
        for tick in ["0", "200", "400", "600", "800", "1000", "1200"] {
            assert!(
                tick_text.iter().any(|label| label == tick),
                "missing axis tick {tick}: {tick_text:?}"
            );
        }
        assert!(
            !text(&before)
                .iter()
                .any(|value| value.starts_with("最大值"))
        );
        let (first, first_hit) = render_snapshot(&bytes, None, 1.0, None);
        let first_text = text(&first);
        for expected in [
            "最大值：980",
            "上四分位数：940",
            "中位数：850",
            "下四分位数：760",
            "最小值：740",
        ] {
            assert!(
                first_text.iter().any(|line| line == expected),
                "missing {expected}: {first_text:?}"
            );
        }
        assert!(first_hit.last_hit().is_none());
        let (second, _) = render_snapshot(&bytes, None, 3.0, None);
        assert!(text(&second).iter().any(|line| line == "最大值：1100"));
        let (_, hovered) = render_snapshot(&bytes, Some(pos2(131.0, 120.0)), 3.0, None);
        let hit = hovered.last_hit().expect("axis band is hovered");
        assert_eq!((hit.category.as_str(), hit.value), ("value1", 850.0));
    }

    #[test]
    fn bullet_hover_distinguishes_actual_and_target_values() {
        let bytes = build_chart(
            L::Bullet,
            &[("财政收入", &[270.0, 250.0, 150.0, 225.0, 300.0], None)],
            |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        tooltip: true,
                        ref_width: 466.0,
                        ref_height: 290.0,
                        bullet_actual_width: 11.0,
                        bullet_band_height: 10.0,
                        bullet_target_width: 34.0,
                        bullet_axis_divisions: 6.0,
                        ..Default::default()
                    },
                )
            },
        );
        let mut chart = decode_chart(&bytes).expect("chart");
        chart.series[0].label = "实际值".to_owned();
        let mut other = decode_chart(&bytes)
            .expect("second series")
            .series
            .remove(0);
        other.label = "目标值".to_owned();
        chart.series.push(other);
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut view = make_test_view(&chart, &painter, rect);
        view.scale = chart_scale(&chart, rect);
        let bounds = special::bullet_bounds(&view);
        for (fraction, name, value, series) in [
            (0.5, "实际值：270", 270.0, 0),
            (250.0 / 300.0, "目标值：250", 250.0, 1),
        ] {
            let pointer = pos2(bounds.left() + bounds.width() * fraction, bounds.center().y);
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let mut interaction = ChartInteraction::default();
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer {
                    position: Some(pointer),
                    ..Default::default()
                },
                &mut interaction,
                ChartTime {
                    elapsed: 1.0,
                    unix_seconds: 1.0,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            let hit = interaction.last_hit().expect("bullet value is hovered");
            assert_eq!((hit.value, hit.series_index), (value, series));
            assert!(frame.shapes.iter().any(|shape| match &shape.shape {
                Shape::Text(text) => text.galley.job.text.contains(name),
                _ => false,
            }));
            frame.textures_delta.clear();
        }
    }

    #[test]
    fn bullet_legend_reflows_ranges_and_rescales_visible_values() {
        let bytes = build_chart(
            L::Bullet,
            &[("收入", &[270.0, 250.0, 150.0, 225.0, 300.0], None)],
            |builder| {
                let colors = builder.create_vector(&[0xff00_00ff_u32, 0x00ff_00ff, 0x0000_ffff]);
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        show_x: true,
                        show_x_label: true,
                        ref_width: 400.0,
                        ref_height: 260.0,
                        bullet_axis_divisions: 6.0,
                        bullet_range_colors: Some(colors),
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&bytes).expect("bullet chart");
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let frame = |interaction: &mut ChartInteraction, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer::default(),
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut output = ctx.end_pass();
            output.textures_delta.clear();
            output.shapes
        };
        let range = |shapes: &[egui::epaint::ClippedShape], tint| {
            shapes.iter().find_map(|item| match &item.shape {
                Shape::Rect(rectangle) if rectangle.fill == tint => Some(rectangle.rect),
                _ => None,
            })
        };
        let green = color(0x00ff_00ff);
        let blue = color(0x0000_ffff);
        let initial = frame(&mut interaction, 0.0);
        let initial_green = range(&initial, green).expect("second range");
        interaction.hidden = 1 << 2;
        frame(&mut interaction, 1.0);
        assert!(interaction.is_animating());
        let middle = frame(&mut interaction, 1.25);
        let final_frame = frame(&mut interaction, 1.5);
        let final_green = range(&final_frame, green).expect("remaining second range");
        let final_blue = range(&final_frame, blue).expect("remaining third range");
        let middle_green = range(&middle, green).expect("moving second range");
        assert!(final_green.left() < middle_green.left());
        assert!(middle_green.left() < initial_green.left());
        assert!((final_green.right() - final_blue.left()).abs() < 0.01);
        assert!(!interaction.is_animating());

        interaction.hidden = (1 << 1) | (1 << 2) | (1 << 3);
        frame(&mut interaction, 2.0);
        let filtered = frame(&mut interaction, 2.5);
        let labels = filtered.iter().filter_map(|item| match &item.shape {
            Shape::Text(text) => Some(text.galley.job.text.as_str()),
            _ => None,
        });
        assert!(labels.clone().any(|label| label == "300"));
        assert!(!labels.clone().any(|label| label == "350"));

        interaction.hidden = 0b1_1111;
        frame(&mut interaction, 3.0);
        let empty = frame(&mut interaction, 3.5);
        let labels = empty.iter().filter_map(|item| match &item.shape {
            Shape::Text(text) => Some(text.galley.job.text.as_str()),
            _ => None,
        });
        assert!(labels.clone().any(|label| label == "收入"));
        assert!(!labels.into_iter().any(|label| label == "0"));

        interaction.hidden = 0b1_1011;
        frame(&mut interaction, 4.0);
        let one_range = frame(&mut interaction, 4.5);
        let labels = one_range.iter().filter_map(|item| match &item.shape {
            Shape::Text(text) => Some(text.galley.job.text.as_str()),
            _ => None,
        });
        assert!(labels.clone().any(|label| label == "30"));
        assert!(labels.clone().any(|label| label == "150"));
        assert!(!labels.into_iter().any(|label| label == "300"));
    }

    #[test]
    fn bullet_last_row_tick_labels_stay_inside_the_chart() {
        let rows = [
            ("one", &[270.0, 250.0, 150.0, 225.0, 300.0][..], None),
            ("two", &[23.0, 26.0, 20.0, 25.0, 30.0][..], None),
            ("three", &[100.0, 550.0, 350.0, 500.0, 600.0][..], None),
            ("four", &[1650.0, 2100.0, 1400.0, 2000.0, 2500.0][..], None),
            ("five", &[3.2, 4.4, 3.5, 4.25, 5.0][..], None),
        ];
        let bytes = build_chart(L::Bullet, &rows, |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    show_x: true,
                    show_x_label: true,
                    ref_width: 400.0,
                    ref_height: 260.0,
                    bullet_axis_divisions: 6.0,
                    ..Default::default()
                },
            )
        });
        let (shapes, _) = render_snapshot(&bytes, None, 1.0, None);
        let last_tick = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == "5" => Some(text),
                _ => None,
            })
            .max_by(|a, b| a.pos.y.total_cmp(&b.pos.y))
            .expect("last tick");
        assert!(last_tick.pos.y + last_tick.galley.size().y <= 260.0);
    }

    #[test]
    fn jade_respects_reference_radii_padding_and_carousel_timing() {
        let bytes = build_chart(
            L::Jade,
            &[("first", &[20.0], None), ("second", &[70.0], None)],
            |builder| {
                let padding = builder.create_vector(&[f32::NAN, 50.0, f32::NAN, f32::NAN]);
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        delay: 1.0,
                        row_hold: 2.0,
                        loop_: true,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 400.0,
                        ref_height: 260.0,
                        padding: Some(padding),
                        jade_inner_radius: 19.0,
                        jade_outer_radius: 90.0,
                        jade_max_value: 90.0,
                        start_angle: 180.0,
                        end_angle: 540.0,
                        tooltip: true,
                        animate: true,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            },
        );
        let chart = decode_chart(&bytes).expect("chart");
        let ctx = egui::Context::default();
        let painter = ctx.layer_painter(egui::LayerId::background());
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let view = make_test_view(&chart, &painter, rect);
        let (center, outer, inner) = radial::jade_frame(&view);
        assert_eq!(center, pos2(160.0, 130.0));
        assert!((outer - 117.0).abs() < 0.01);
        assert!((inner - 24.7).abs() < 0.01);

        for (elapsed, expected) in [(0.9, None), (1.0, Some("first：")), (3.0, Some("second："))]
        {
            let (shapes, interaction) = render_snapshot(&bytes, None, elapsed, None);
            let tooltip = shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text.contains('：') => {
                    Some(text.galley.job.text.as_str())
                }
                _ => None,
            });
            match expected {
                Some(prefix) => assert!(tooltip.is_some_and(|text| text.starts_with(prefix))),
                None => assert!(tooltip.is_none()),
            }
            assert!(interaction.last_hit().is_none());
        }
    }

    #[test]
    fn gantt_custom_width_preserves_zero_and_can_overlap_rows() {
        let snapshot = |custom, height| {
            build_chart(
                L::Gantt,
                &[
                    ("first", &[0.5], None),
                    ("second", &[0.5], None),
                    ("third", &[0.5], None),
                ],
                |builder| {
                    crate::chart_generated::ChartStyle::create(
                        builder,
                        &ChartStyleArgs {
                            legend: false,
                            ref_width: 400.0,
                            ref_height: 260.0,
                            gantt_height: height,
                            gantt_custom_height: custom,
                            ..Default::default()
                        },
                    )
                },
            )
        };
        let heights = |bytes: &[u8]| {
            render_snapshot(bytes, None, 0.0, None)
                .0
                .into_iter()
                .filter_map(|shape| match shape.shape {
                    Shape::Rect(rect) if rect.fill.a() > 0 => Some(rect.rect.height()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        assert!(!heights(&snapshot(false, 0.0)).is_empty());
        assert!(heights(&snapshot(true, 0.0)).is_empty());
        assert!(
            heights(&snapshot(true, 100.0))
                .into_iter()
                .any(|height| (height - 100.0).abs() < 0.01)
        );
        assert!(
            heights(&snapshot(false, 20.0))
                .into_iter()
                .any(|height| (height - 20.0).abs() < 0.01)
        );
    }

    #[test]
    fn gantt_hover_reports_bound_fields_and_the_unscaled_progress() {
        let bytes = build_chart(L::Gantt, &[("first", &[0.5], None)], |builder| {
            let category = builder.create_string("name");
            let start = builder.create_string("startTime");
            let end = builder.create_string("截止时间");
            let value = builder.create_string("value");
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs {
                    tooltip_decimals: 0,
                    ..Default::default()
                },
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    legend: false,
                    tooltip: true,
                    gantt_x_top: true,
                    ref_width: 400.0,
                    ref_height: 260.0,
                    tooltip_field_x: Some(start),
                    tooltip_field_end: Some(end),
                    tooltip_field_category: Some(category),
                    tooltip_field_value: Some(value),
                    category_options: Some(options),
                    ..Default::default()
                },
            )
        });
        let (shapes, interaction) = render_snapshot(&bytes, Some(pos2(90.0, 137.0)), 0.0, None);
        let hit = interaction.last_hit().expect("task is hovered");
        assert_eq!(hit.value, 0.5);
        let text: Vec<&str> = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        for expected in [
            "name：first",
            "startTime：1970-01-01",
            "截止时间：1970-01-01",
            "value：1",
        ] {
            assert!(text.contains(&expected), "missing {expected}: {text:?}");
        }
    }

    #[test]
    fn path_uses_reference_ticks_and_reports_all_hover_fields() {
        let rows = [
            ("示例1", &[100.0][..], Some(48.0)),
            ("示例2", &[230.0][..], Some(135.0)),
            ("示例3", &[180.0][..], Some(20.0)),
            ("示例4", &[60.0][..], Some(85.0)),
            ("示例5", &[280.0][..], Some(50.0)),
        ];
        let bytes = build_chart(L::Path, &rows, |builder| {
            let x = builder.create_string("x轴");
            let category = builder.create_string("分类");
            let y = builder.create_string("y轴");
            let options = crate::chart_generated::CategoryOptions::create(
                builder,
                &CategoryOptionsArgs {
                    tooltip_decimals: 0,
                    ..Default::default()
                },
            );
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    ref_width: 400.0,
                    ref_height: 260.0,
                    path_nice_axes: true,
                    legend: true,
                    points: true,
                    point_radius: 7.0,
                    tooltip: true,
                    tooltip_field_x: Some(x),
                    tooltip_field_category: Some(category),
                    tooltip_field_value: Some(y),
                    category_options: Some(options),
                    ..Default::default()
                },
            )
        });
        let (shapes, interaction) = render_snapshot(&bytes, Some(pos2(144.0, 169.0)), 0.0, None);
        let hit = interaction.last_hit().expect("first path point is hovered");
        assert_eq!(hit.category, "示例1");
        let text: Vec<&str> = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        for expected in [
            "30",
            "60",
            "90",
            "120",
            "150",
            "50",
            "250",
            "分类：示例1",
            "x轴：48",
            "y轴：100",
        ] {
            assert!(text.contains(&expected), "missing {expected}: {text:?}");
        }
    }

    #[test]
    fn path_carousel_shows_field_tooltips_and_guides_without_pointer_hits() {
        let rows = [
            ("示例1", &[100.0][..], Some(48.0)),
            ("示例2", &[230.0][..], Some(135.0)),
            ("示例3", &[180.0][..], Some(20.0)),
            ("示例4", &[60.0][..], Some(85.0)),
            ("示例5", &[280.0][..], Some(50.0)),
        ];
        let snapshot = |animate, playback| {
            build_chart(L::Path, &rows, |builder| {
                let options = crate::chart_generated::CategoryOptions::create(
                    builder,
                    &CategoryOptionsArgs {
                        playback,
                        delay: 1.0,
                        row_hold: 2.0,
                        loop_: true,
                        vertical_pointer: true,
                        pointer_color: 0xff00_ffff,
                        pointer_style: crate::LineStyle::Solid,
                        tooltip_icon: true,
                        tooltip_decimals: 0,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        ref_width: 400.0,
                        ref_height: 260.0,
                        path_nice_axes: true,
                        legend: true,
                        animate,
                        points: true,
                        point_shape: PointShape::Diamond,
                        point_radius: 7.0,
                        tooltip: true,
                        category_options: Some(options),
                        ..Default::default()
                    },
                )
            })
        };
        let carousel = snapshot(
            true,
            crate::chart_generated::CategoryPlaybackMode::CarouselCurrent,
        );
        let text = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let guide = |shapes: &[egui::epaint::ClippedShape]| {
            shapes.iter().any(|shape| matches!(
                &shape.shape,
                Shape::Path(path)
                    if path.stroke.color == egui::epaint::ColorMode::Solid(Color32::from_rgb(255, 0, 255))
                        && path.points.len() == 2
                        && (path.points[0].x - path.points[1].x).abs() < 0.01
            ))
        };

        let (before, _) = render_snapshot(&carousel, None, 0.9, None);
        assert!(!text(&before).iter().any(|line| line.starts_with("分类：")));
        assert!(!guide(&before));
        for (time, category, x, y) in [
            (1.1, "示例1", "48", "100"),
            (3.1, "示例2", "135", "230"),
            (11.1, "示例1", "48", "100"),
        ] {
            let (shapes, interaction) = render_snapshot(&carousel, None, time, None);
            let labels = text(&shapes);
            for expected in [
                format!("分类：{category}"),
                format!("x轴：{x}"),
                format!("y轴：{y}"),
            ] {
                assert!(labels.contains(&expected), "missing {expected}: {labels:?}");
            }
            assert!(guide(&shapes));
            assert!(interaction.last_hit().is_none());
            let tooltip_start = shapes
                .iter()
                .position(|shape| matches!(
                    &shape.shape, Shape::Text(text) if text.galley.job.text.starts_with("分类：")
                ))
                .expect("tooltip text");
            assert!(
                !shapes[tooltip_start..].iter().any(|shape| matches!(
                    &shape.shape, Shape::Path(path)
                        if path.fill == Color32::from_rgb(56, 162, 244) && path.points.len() == 4
                )),
                "a later path marker would cover the tooltip"
            );
            assert!(!shapes.iter().any(|shape| matches!(
                &shape.shape, Shape::Circle(circle)
                    if circle.fill == Color32::from_rgb(56, 162, 244) && circle.center.y > 40.0
            )));
        }
        let (blank, _) = render_snapshot(&carousel, Some(pos2(20.0, 20.0)), 3.1, None);
        assert!(!text(&blank).iter().any(|line| line.starts_with("分类：")));
        let (hovered, interaction) =
            render_snapshot(&carousel, Some(pos2(144.0, 169.0)), 3.1, None);
        assert!(text(&hovered).contains(&"分类：示例1".to_owned()));
        assert_eq!(
            interaction.last_hit().map(|hit| hit.category.as_str()),
            Some("示例1")
        );
        for bytes in [
            snapshot(
                false,
                crate::chart_generated::CategoryPlaybackMode::CarouselCurrent,
            ),
            snapshot(true, crate::chart_generated::CategoryPlaybackMode::Scroll),
        ] {
            let (shapes, _) = render_snapshot(&bytes, None, 3.1, None);
            assert!(!text(&shapes).iter().any(|line| line.starts_with("分类：")));
        }
    }

    #[test]
    fn range_area_and_stream_gradient_demo_record_hits() {
        for smooth in [false, true] {
            let bytes = build_chart(
                L::RangeArea,
                &[
                    ("Mon", &[20.0, 60.0], None),
                    ("Tue", &[30.0, 75.0], None),
                    ("Wed", &[25.0, 70.0], None),
                ],
                |b| {
                    crate::chart_generated::ChartStyle::create(
                        b,
                        &ChartStyleArgs {
                            tooltip: false,
                            smooth,
                            range_area_center_value: false,
                            ..Default::default()
                        },
                    )
                },
            );
            let mut found = None;
            for x in (60..=360).step_by(20) {
                for y in (60..=200).step_by(15) {
                    let (_, interaction) =
                        render_snapshot(&bytes, Some(pos2(x as f32, y as f32)), 1.0, None);
                    if let Some(hit) = interaction.last_hit() {
                        found = Some(hit.clone());
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
            let hit = found.unwrap_or_else(|| {
                panic!("expected RangeArea band hit (smooth={smooth}) without center line")
            });
            assert_eq!(hit.series_index, 0);
            assert!(["Mon", "Tue", "Wed"].contains(&hit.category.as_str()));
        }

        for tooltip in [false, true] {
            let mut b = flatbuffers::FlatBufferBuilder::new();
            let mut fb_rows = Vec::new();
            for lbl_str in ["Mon", "Tue", "Wed"] {
                let lbl = b.create_string(lbl_str);
                let vals = b.create_vector(&[30.0, 40.0]);
                fb_rows.push(crate::chart_generated::ChartRow::create(
                    &mut b,
                    &ChartRowArgs {
                        label: Some(lbl),
                        values: Some(vals),
                        ..Default::default()
                    },
                ));
            }
            let rows = b.create_vector(&fb_rows);
            let s0_lbl = b.create_string("S0");
            let s1_lbl = b.create_string("S1");
            let s0 = crate::chart_generated::ChartSeries::create(
                &mut b,
                &ChartSeriesArgs {
                    label: Some(s0_lbl),
                    color: 0x1273_7aff,
                    ..Default::default()
                },
            );
            let s1 = crate::chart_generated::ChartSeries::create(
                &mut b,
                &ChartSeriesArgs {
                    label: Some(s1_lbl),
                    color: 0xa842_7dff,
                    ..Default::default()
                },
            );
            let series = b.create_vector(&[s0, s1]);
            let style = crate::chart_generated::ChartStyle::create(
                &mut b,
                &ChartStyleArgs {
                    stream_gradient_demo: true,
                    boundary_gap: false,
                    smooth: true,
                    points: false,
                    labels: false,
                    opacity: 1.0,
                    tooltip,
                    ..Default::default()
                },
            );
            let snap = ChartSnapshot::create(
                &mut b,
                &ChartSnapshotArgs {
                    layout: L::StackedArea,
                    rows: Some(rows),
                    series: Some(series),
                    style: Some(style),
                    ..Default::default()
                },
            );
            crate::chart_generated::finish_chart_snapshot_buffer(&mut b, snap);
            let bytes = b.finished_data().to_vec();

            let (_, interaction) = render_snapshot(&bytes, Some(pos2(200.0, 120.0)), 1.0, None);
            let hit = interaction.last_hit().unwrap_or_else(|| {
                panic!("expected StreamGradientDemo hit with points=false, labels=false, tooltip={tooltip}")
            });
            assert_eq!(hit.category, "Tue");
            assert_eq!(hit.data_index, 1);
            assert!(hit.series_index <= 1);
        }
    }

    #[test]
    fn light_theme_tooltip_name_and_zoom_handle_use_readable_light_colors() {
        let tooltip_bytes = build_chart(
            L::Columns,
            &[("Jan", &[50.0], None), ("Feb", &[80.0], None)],
            |b| {
                let cat = crate::chart_generated::CategoryOptions::create(
                    b,
                    &CategoryOptionsArgs {
                        tooltip_name_color: 0,
                        ..Default::default()
                    },
                );
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        theme: ChartTheme::Light,
                        tooltip: true,
                        category_options: Some(cat),
                        ..Default::default()
                    },
                )
            },
        );
        let mut tooltip_shapes = Vec::new();
        for x in (60..=360).step_by(20) {
            let (shapes, interaction) =
                render_snapshot(&tooltip_bytes, Some(pos2(x as f32, 130.0)), 1.0, None);
            if interaction.last_hit().is_some() {
                tooltip_shapes = shapes;
                break;
            }
        }
        let expected_muted = Color32::from_rgba_unmultiplied(75, 85, 99, 210);
        let has_muted_tooltip_name = tooltip_shapes.iter().any(|s| match &s.shape {
            Shape::Text(text) => text
                .galley
                .job
                .sections
                .iter()
                .any(|sec| sec.format.color == expected_muted),
            _ => false,
        });
        assert!(
            has_muted_tooltip_name,
            "Light-theme tooltip with tooltip_name_color=0 must render theme_muted_ink"
        );

        let zoom_bytes = build_chart(
            L::Rain,
            &[
                ("D1", &[10.0, 20.0], None),
                ("D2", &[30.0, 40.0], None),
                ("D3", &[20.0, 35.0], None),
            ],
            |b| {
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        theme: ChartTheme::Light,
                        show_data_zoom: true,
                        zoom_handle_color: 0,
                        ..Default::default()
                    },
                )
            },
        );
        let (zoom_shapes, _) = render_snapshot(&zoom_bytes, None, 1.0, None);
        let expected_handle = Color32::from_rgb(0x94, 0xa3, 0xb8);
        let has_light_handle = zoom_shapes.iter().any(|s| match &s.shape {
            Shape::Rect(r) => r.fill == expected_handle,
            _ => false,
        });
        assert!(
            has_light_handle,
            "Light-theme zoom handle with zoom_handle_color=0 must render #94a3b8"
        );
    }

    #[test]
    fn texture_image_paths_render_real_texture_meshes_and_uvs() {
        let full_uv = [pos2(0.0, 0.0), pos2(1.0, 1.0)];

        // 1. GaugePointerType::Image
        let gauge_bytes = build_chart(L::Gauge, &[("G", &[65.0], None)], |b| {
            let key = b.create_string("gauge-ptr");
            crate::chart_generated::ChartStyle::create(
                b,
                &ChartStyleArgs {
                    gauge_show_pointer: true,
                    gauge_pointer_type: GaugePointerType::Image,
                    gauge_pointer_image_key: Some(key),
                    ..Default::default()
                },
            )
        });
        let (shapes, ids) = run_with_textures(&gauge_bytes, None, 0.0, &["gauge-ptr"]);
        let gauge_mesh = shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Mesh(m) if m.texture_id == ids["gauge-ptr"] => Some(m),
                _ => None,
            })
            .expect("GaugePointerType::Image must emit textured mesh");
        assert_eq!(gauge_mesh.vertices.len(), 4);
        assert!(gauge_mesh.vertices.iter().any(|v| v.uv == full_uv[0]));
        assert!(gauge_mesh.vertices.iter().any(|v| v.uv == full_uv[1]));

        // 2. PieDecorationType::Image (rotation changes vertices between t=0 and t=1)
        let pie_bytes = build_chart(
            L::Donut,
            &[("A", &[60.0], None), ("B", &[40.0], None)],
            |b| {
                let key = b.create_string("pie-dec");
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        pie_decoration_show: true,
                        pie_decoration_type: PieDecorationType::Image,
                        pie_decoration_image_key: Some(key),
                        pie_decoration_speed: 90.0,
                        ..Default::default()
                    },
                )
            },
        );
        let (s0, ids0) = run_with_textures(&pie_bytes, None, 0.0, &["pie-dec"]);
        let (s1, ids1) = run_with_textures(&pie_bytes, None, 1.0, &["pie-dec"]);
        let m0 = s0
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Mesh(m) if m.texture_id == ids0["pie-dec"] => Some(m),
                _ => None,
            })
            .expect("PieDecorationType::Image at t=0");
        let m1 = s1
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Mesh(m) if m.texture_id == ids1["pie-dec"] => Some(m),
                _ => None,
            })
            .expect("PieDecorationType::Image at t=1");
        assert_eq!(m0.vertices.len(), 4);
        assert_ne!(
            m0.vertices.iter().map(|v| v.pos).collect::<Vec<_>>(),
            m1.vertices.iter().map(|v| v.pos).collect::<Vec<_>>(),
            "PieDecorationType::Image must rotate between elapsed=0.0 and elapsed=1.0"
        );

        // 3. TopShapeType::Image (normal vs highlight on hover)
        let top_bytes = build_chart(
            L::Columns,
            &[("A", &[80.0], None), ("B", &[50.0], None)],
            |b| {
                let norm = b.create_string("top-norm");
                let hi = b.create_string("top-hi");
                let cat = crate::chart_generated::CategoryOptions::create(
                    b,
                    &CategoryOptionsArgs::default(),
                );
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        bar_top_shape: true,
                        bar_top_shape_type: TopShapeType::Image,
                        bar_top_shape_image_key: Some(norm),
                        bar_top_shape_highlight_image_key: Some(hi),
                        category_options: Some(cat),
                        ..Default::default()
                    },
                )
            },
        );
        let (norm_shapes, norm_ids) =
            run_with_textures(&top_bytes, None, 0.0, &["top-norm", "top-hi"]);
        assert!(
            norm_shapes.iter().any(
                |s| matches!(&s.shape, Shape::Mesh(m) if m.texture_id == norm_ids["top-norm"])
            ),
            "TopShapeType::Image must emit top-norm when unhovered"
        );
        let mut saw_hi = false;
        for x in (60..=360).step_by(20) {
            let (hi_shapes, hi_ids) = run_with_textures(
                &top_bytes,
                Some(pos2(x as f32, 130.0)),
                0.0,
                &["top-norm", "top-hi"],
            );
            if hi_shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Mesh(m) if m.texture_id == hi_ids["top-hi"]))
            {
                saw_hi = true;
                break;
            }
        }
        assert!(
            saw_hi,
            "TopShapeType::Image must emit top-hi when bar is hovered"
        );

        // 4. dynamic_bar_top_image on Columns, Columns3d, RacingBars
        for layout in [L::Columns, L::Columns3d, L::RacingBars] {
            let dyn_bytes =
                build_chart(layout, &[("A", &[80.0], None), ("B", &[60.0], None)], |b| {
                    let key = b.create_string("dyn-top");
                    crate::chart_generated::ChartStyle::create(
                        b,
                        &ChartStyleArgs {
                            dynamic_bar_top_image_enabled: true,
                            dynamic_bar_top_image_key: Some(key),
                            dynamic_bar_top_image_width: 18.0,
                            dynamic_bar_top_image_height: 12.0,
                            ..Default::default()
                        },
                    )
                });
            let (shapes, ids) = run_with_textures(&dyn_bytes, None, 0.5, &["dyn-top"]);
            let dyn_mesh = shapes
                .iter()
                .find_map(|s| match &s.shape {
                    Shape::Mesh(m) if m.texture_id == ids["dyn-top"] => Some(m),
                    _ => None,
                })
                .unwrap_or_else(|| panic!("dynamic_bar_top_image must emit mesh on {layout:?}"));
            let size = dyn_mesh.calc_bounds().size();
            assert!(
                size.x > 10.0 && size.y > 6.0,
                "expected non-degenerate dynamic top image bounds on {layout:?}, got {size:?}"
            );
        }

        // 5. bar_texture_key on BarBubbles (corner=0 -> Mesh, corner=4 -> Rect) and Columns3d (cuboid + Cylinder)
        for corner in [0.0_f32, 4.0] {
            let bb_bytes = build_chart(L::BarBubbles, &[("A", &[80.0], None)], |b| {
                let key = b.create_string("bar-tex");
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        bar_texture_key: Some(key),
                        corner,
                        ..Default::default()
                    },
                )
            });
            let (shapes, ids) = run_with_textures(&bb_bytes, None, 0.0, &["bar-tex"]);
            let tex_id = ids["bar-tex"];
            if corner == 0.0 {
                assert!(
                    shapes
                        .iter()
                        .any(|s| matches!(&s.shape, Shape::Mesh(m) if m.texture_id == tex_id)),
                    "BarBubbles corner=0 must emit textured Shape::Mesh"
                );
            } else {
                assert!(
                    shapes.iter().any(
                        |s| matches!(&s.shape, Shape::Rect(r) if r.fill_texture_id() == tex_id)
                    ),
                    "BarBubbles corner=4 must emit textured Shape::Rect"
                );
            }
        }
        for shape3d in [Bar3dShape::Cuboid, Bar3dShape::Cylinder] {
            let c3d_bytes = build_chart(L::Columns3d, &[("A", &[80.0], None)], |b| {
                let key = b.create_string("bar-tex");
                crate::chart_generated::ChartStyle::create(
                    b,
                    &ChartStyleArgs {
                        bar_texture_key: Some(key),
                        bar3d_shape: shape3d,
                        ..Default::default()
                    },
                )
            });
            let (shapes, ids) = run_with_textures(&c3d_bytes, None, 0.0, &["bar-tex"]);
            let rect_shape = shapes
                .iter()
                .find_map(|s| match &s.shape {
                    Shape::Rect(r) if r.fill_texture_id() == ids["bar-tex"] => Some(r),
                    _ => None,
                })
                .unwrap_or_else(|| panic!("Columns3d {shape3d:?} must emit textured Shape::Rect"));
            assert_eq!(
                rect_shape.brush.as_ref().map(|b| b.uv),
                Some(Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)))
            );
        }

        // 6. ConnectedBubbles row.image_key
        let mut b = flatbuffers::FlatBufferBuilder::new();
        let img_key = b.create_string("bubble-img");
        let lbl1 = b.create_string("N1");
        let lbl2 = b.create_string("N2");
        let v1 = b.create_vector(&[30.0, 20.0]);
        let v2 = b.create_vector(&[70.0, 30.0]);
        let r1 = crate::chart_generated::ChartRow::create(
            &mut b,
            &ChartRowArgs {
                label: Some(lbl1),
                values: Some(v1),
                x: 10.0,
                image_key: Some(img_key),
                ..Default::default()
            },
        );
        let r2 = crate::chart_generated::ChartRow::create(
            &mut b,
            &ChartRowArgs {
                label: Some(lbl2),
                values: Some(v2),
                x: 40.0,
                image_key: Some(img_key),
                ..Default::default()
            },
        );
        let rows = b.create_vector(&[r1, r2]);
        let s_lbl = b.create_string("S");
        let s0 = crate::chart_generated::ChartSeries::create(
            &mut b,
            &ChartSeriesArgs {
                label: Some(s_lbl),
                color: 0x38a2_f4ff,
                ..Default::default()
            },
        );
        let series = b.create_vector(&[s0]);
        let style = crate::chart_generated::ChartStyle::create(
            &mut b,
            &ChartStyleArgs {
                points: true,
                point_shape: crate::PointShape::Circle,
                ..Default::default()
            },
        );
        let snap = ChartSnapshot::create(
            &mut b,
            &ChartSnapshotArgs {
                layout: L::ConnectedBubbles,
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut b, snap);
        let (cb_shapes, cb_ids) = run_with_textures(b.finished_data(), None, 0.0, &["bubble-img"]);
        let cb_mesh = cb_shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Mesh(m) if m.texture_id == cb_ids["bubble-img"] => Some(m),
                _ => None,
            })
            .expect("ConnectedBubbles row.image_key must emit textured mesh");
        assert_eq!(cb_mesh.vertices.len(), 4);
        assert!(cb_mesh.vertices.iter().any(|v| v.uv == full_uv[0]));
        assert!(cb_mesh.vertices.iter().any(|v| v.uv == full_uv[1]));
    }

    #[test]
    fn gauge_animates_its_pointer_and_value_while_the_track_updates_immediately() {
        let bytes = build_chart(L::Gauge, &[("value", &[22.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    minimum: 0.0,
                    maximum: 10.0,
                    precision: 2,
                    gauge_ticks: false,
                    gauge_show_scale: false,
                    gauge_show_name: false,
                    gauge_pointer_type: GaugePointerType::Line,
                    gauge_pointer_color: 0xff0000ff,
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("gauge chart");
        chart.palette = vec![0x1084_dfff, 0xb4cb_ebff];
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let render = |chart: &Chart, interaction: &mut ChartInteraction, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                chart,
                rect,
                ChartPointer::default(),
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame.shapes
        };
        let pointer = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::LineSegment { points, stroke } if stroke.color == Color32::RED => {
                        Some(points[1])
                    }
                    _ => None,
                })
                .expect("gauge pointer")
        };
        let text = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let track = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Mesh(mesh) => Some(
                        mesh.vertices
                            .iter()
                            .map(|vertex| (vertex.pos, vertex.color))
                            .collect::<Vec<_>>(),
                    ),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let start = render(&chart, &mut interaction, 1.0);
        assert_eq!(text(&start), ["0"]);
        assert!(interaction.is_animating());
        let early = render(&chart, &mut interaction, 1.15);
        assert_eq!(text(&early), ["3"]);
        let middle = render(&chart, &mut interaction, 1.3);
        assert_eq!(text(&middle), ["11"]);
        let end = render(&chart, &mut interaction, 1.61);
        assert_eq!(text(&end), ["22"]);
        assert_ne!(pointer(&start), pointer(&middle));
        assert_ne!(pointer(&middle), pointer(&end));
        assert!(!interaction.is_animating());

        chart.style.maximum = Some(100.0);
        let updated = render(&chart, &mut interaction, 2.0);
        assert_eq!(pointer(&updated), pointer(&end));
        assert_eq!(text(&updated), ["22"]);
        let colors = track(&updated)
            .into_iter()
            .flatten()
            .map(|(_, color)| color)
            .collect::<Vec<_>>();
        assert!(colors.contains(&Color32::from_rgb(0x10, 0x84, 0xdf)));
        assert!(colors.contains(&Color32::from_rgb(0xb4, 0xcb, 0xeb)));
        let moving = render(&chart, &mut interaction, 2.15);
        let finished = render(&chart, &mut interaction, 2.31);
        assert_ne!(pointer(&moving), pointer(&updated));
        assert_ne!(pointer(&moving), pointer(&finished));
        assert_eq!(track(&updated), track(&finished));
        assert!(!interaction.is_animating());

        chart.rows[0].values[0] = Some(3.0);
        let changed = render(&chart, &mut interaction, 3.0);
        assert_eq!(text(&changed), ["22"]);
        let halfway = render(&chart, &mut interaction, 3.15);
        assert_eq!(text(&halfway), ["5"]);
        let complete = render(&chart, &mut interaction, 3.31);
        assert_eq!(text(&complete), ["3"]);
        chart.rows[0].values[0] = Some(3.25);
        render(&chart, &mut interaction, 4.0);
        let fractional = render(&chart, &mut interaction, 4.15);
        assert_eq!(text(&fractional), ["3.22"]);
        render(&chart, &mut interaction, 4.31);
        chart.rows[0].values[0] = Some(3.0);
        render(&chart, &mut interaction, 5.0);
        let returning = render(&chart, &mut interaction, 5.15);
        assert_eq!(text(&returning), ["3.03"]);
    }

    #[test]
    fn gauge_draws_requested_major_and_minor_ticks() {
        let bytes = build_chart(L::Gauge, &[("value", &[22.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    minimum: 0.0,
                    maximum: 100.0,
                    gauge_scale_step: 20.0,
                    gauge_show_pointer: false,
                    gauge_show_name: false,
                    gauge_show_value: false,
                    ..Default::default()
                },
            )
        });
        let (shapes, _) = render_snapshot(&bytes, None, 0.0, None);
        let labels = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(labels, ["0", "20", "40", "60", "80", "100"]);
        assert_eq!(
            shapes
                .iter()
                .filter(|shape| matches!(shape.shape, Shape::LineSegment { .. }))
                .count(),
            26
        );
        let thirds = build_chart(L::Gauge, &[("value", &[22.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    minimum: 0.0,
                    maximum: 100.0,
                    gauge_scale_step: 100.0 / 3.0,
                    gauge_show_pointer: false,
                    gauge_show_name: false,
                    gauge_show_value: false,
                    ..Default::default()
                },
            )
        });
        let (shapes, _) = render_snapshot(&thirds, None, 0.0, None);
        let labels = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(labels, ["0", "33", "67", "100"]);

        let large = build_chart(L::Gauge, &[("value", &[22.0], None)], |builder| {
            crate::chart_generated::ChartStyle::create(
                builder,
                &ChartStyleArgs {
                    minimum: 0.0,
                    maximum: 1_000_000.0,
                    gauge_scale_step: 200_000.0,
                    ..Default::default()
                },
            )
        });
        assert_eq!(
            decode_chart(&large)
                .expect("large range")
                .style
                .gauge_scale_step,
            200_000.0
        );
    }

    #[test]
    fn gauge_labels_move_inward_when_tick_length_increases() {
        let label_y = |tick_length| {
            let bytes = build_chart(L::Gauge, &[("value", &[5.0], None)], |builder| {
                crate::chart_generated::ChartStyle::create(
                    builder,
                    &ChartStyleArgs {
                        minimum: 0.0,
                        maximum: 10.0,
                        ref_width: 400.0,
                        ref_height: 260.0,
                        start_angle: 152.0,
                        end_angle: 388.0,
                        gauge_tick_length: tick_length,
                        gauge_show_name: false,
                        gauge_show_value: false,
                        ..Default::default()
                    },
                )
            });
            let (shapes, _) = render_snapshot(&bytes, None, 0.0, None);
            shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text == "5" => Some(text.pos.y),
                    _ => None,
                })
                .expect("middle gauge scale label")
        };
        let short_ticks = label_y(20.0);
        let long_ticks = label_y(30.0);
        assert!((long_ticks - short_ticks - 10.0).abs() < 0.1);
    }

    #[test]
    fn non_positive_gauge_size_does_not_emit_negative_hit_rect() {
        let bytes = build_chart(L::Gauge, &[("A", &[50.0], None)], |b| {
            crate::chart_generated::ChartStyle::create(
                b,
                &ChartStyleArgs {
                    gauge_size: -10.0,
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("gauge");
        chart.style.gauge_size = -10.0;
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(200.0, 200.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut interaction = ChartInteraction::default();
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer {
                position: Some(Pos2::new(100.0, 100.0)),
                pressed: false,
                origin: None,
                held: false,
            },
            &mut interaction,
            ChartTime {
                elapsed: 1.0,
                unix_seconds: 0.0,
            },
            None,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(interaction.last_hit().is_none());
    }

    #[test]
    fn sparse_highlight_vectors_preserve_series_zero_defaults_and_apply_series_one() {
        let mut b = flatbuffers::FlatBufferBuilder::new();
        let lbl = b.create_string("A");
        let vals = b.create_vector(&[40.0_f64, 60.0_f64]);
        let row = crate::chart_generated::ChartRow::create(
            &mut b,
            &ChartRowArgs {
                label: Some(lbl),
                values: Some(vals),
                ..Default::default()
            },
        );
        let rows = b.create_vector(&[row]);
        let s0_lbl = b.create_string("S0");
        let s0 = crate::chart_generated::ChartSeries::create(
            &mut b,
            &ChartSeriesArgs {
                label: Some(s0_lbl),
                color: 0x38a2_f4ff,
                ..Default::default()
            },
        );
        let s1_lbl = b.create_string("S1");
        let s1 = crate::chart_generated::ChartSeries::create(
            &mut b,
            &ChartSeriesArgs {
                label: Some(s1_lbl),
                color: 0x42d3_c1ff,
                ..Default::default()
            },
        );
        let series = b.create_vector(&[s0, s1]);

        let hi_border_colors = b.create_vector(&[0_u32, 0x00ff_00ff_u32]);
        let hi_border_widths = b.create_vector(&[0.0_f32, 4.0_f32]);
        let hi_text_colors = b.create_vector(&[0_u32, 0x1122_33ff_u32]);
        let hi_text_sizes = b.create_vector(&[0.0_f32, 22.0_f32]);
        let style = crate::chart_generated::ChartStyle::create(
            &mut b,
            &ChartStyleArgs {
                ref_width: 400.0,
                ref_height: 260.0,
                labels: true,
                label_show_name: false,
                label_show_value: true,
                label_color: 0xffdd_bbff,
                label_font_size: 12.0,
                show_x_label: false,
                show_y_label: false,
                row_carousel: true,
                highlight_border_colors: Some(hi_border_colors),
                highlight_border_widths: Some(hi_border_widths),
                highlight_text_colors: Some(hi_text_colors),
                highlight_text_sizes: Some(hi_text_sizes),
                ..Default::default()
            },
        );
        let snap = ChartSnapshot::create(
            &mut b,
            &ChartSnapshotArgs {
                layout: L::Columns,
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut b, snap);

        let (shapes, _) = render_snapshot(b.finished_data(), None, 0.0, None);

        let green_borders: Vec<_> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Rect(rect) if rect.stroke.color == Color32::from_rgb(0x00, 0xff, 0x00) => {
                    Some(rect.stroke.width)
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            green_borders.len(),
            1,
            "only Series 1 should get the highlight border"
        );
        assert!((green_borders[0] - 4.0).abs() < 0.01);

        let label_40 = shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(text) if text.galley.job.text == "40" => Some(text),
                _ => None,
            })
            .expect("Series 0 label '40'");
        let sec_40 = &label_40.galley.job.sections[0];
        assert_eq!(
            sec_40.format.color,
            Color32::from_rgb(0xff, 0xdd, 0xbb),
            "Series 0 with sentinel 0 must keep default label_color, not TRANSPARENT or Series 1 color"
        );
        assert!((sec_40.format.font_id.size - 12.0).abs() < 0.01);

        let label_60 = shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(text) if text.galley.job.text == "60" => Some(text),
                _ => None,
            })
            .expect("Series 1 label '60'");
        let sec_60 = &label_60.galley.job.sections[0];
        assert_eq!(sec_60.format.color, Color32::from_rgb(0x11, 0x22, 0x33));
        assert!((sec_60.format.font_id.size - 22.0).abs() < 0.01);
    }

    #[test]
    fn waffle_auto_grid_ignores_non_positive_waffle_size() {
        let bytes = build_chart(L::Waffle, &[("A", &[50.0], None)], |b| {
            crate::chart_generated::ChartStyle::create(
                b,
                &ChartStyleArgs {
                    waffle_auto_grid: true,
                    waffle_size: 10.0,
                    waffle_item_gap: 20.0,
                    ..Default::default()
                },
            )
        });
        let mut chart = decode_chart(&bytes).expect("waffle");
        chart.style.waffle_size = -10.0;
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(200.0, 200.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut interaction = ChartInteraction::default();
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer {
                position: Some(Pos2::new(100.0, 100.0)),
                pressed: false,
                origin: None,
                held: false,
            },
            &mut interaction,
            ChartTime {
                elapsed: 0.0,
                unix_seconds: 0.0,
            },
            None,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(interaction.last_hit().is_none());
        assert!(
            !out.shapes.iter().any(|s| matches!(s.shape, Shape::Rect(_))),
            "non-positive waffle_size must not emit cell rects even when step > 0"
        );
    }

    fn assert_shapes_finite(shapes: &[egui::epaint::ClippedShape], label: &str) {
        for (idx, clipped) in shapes.iter().enumerate() {
            assert!(
                clipped.clip_rect.is_finite(),
                "{label}: shape {idx} clip_rect non-finite"
            );
            match &clipped.shape {
                Shape::Noop => {}
                Shape::Vec(vec) => {
                    for s in vec {
                        assert!(
                            s.visual_bounding_rect().is_finite(),
                            "{label}: nested shape {idx} non-finite"
                        );
                    }
                }
                Shape::Circle(c) => {
                    assert!(
                        c.center.is_finite() && c.radius.is_finite() && c.stroke.width.is_finite(),
                        "{label}: circle {idx} non-finite"
                    );
                }
                Shape::Ellipse(e) => {
                    assert!(
                        e.center.is_finite() && e.radius.is_finite() && e.stroke.width.is_finite(),
                        "{label}: ellipse {idx} non-finite"
                    );
                }
                Shape::LineSegment { points, stroke } => {
                    assert!(
                        points[0].is_finite() && points[1].is_finite() && stroke.width.is_finite(),
                        "{label}: line_segment {idx} non-finite"
                    );
                }
                Shape::Path(p) => {
                    assert!(
                        p.points.iter().all(|pt| pt.is_finite()) && p.stroke.width.is_finite(),
                        "{label}: path {idx} non-finite: {:?}",
                        p.points
                    );
                }
                Shape::Rect(r) => {
                    assert!(
                        r.rect.is_finite() && r.stroke.width.is_finite(),
                        "{label}: rect {idx} non-finite"
                    );
                }
                Shape::Text(t) => {
                    assert!(t.pos.is_finite(), "{label}: text {idx} non-finite");
                }
                Shape::Mesh(m) => {
                    assert!(
                        m.vertices.iter().all(|v| v.pos.is_finite()),
                        "{label}: mesh {idx} non-finite"
                    );
                }
                other => {
                    assert!(
                        other.visual_bounding_rect().is_finite(),
                        "{label}: shape {idx} non-finite"
                    );
                }
            }
        }
    }

    #[test]
    fn reference_lines_preserve_index_alignment_across_zero_widths_and_nan_values() {
        let mut b = flatbuffers::FlatBufferBuilder::new();
        let lbl = b.create_string("A");
        let vals = b.create_vector(&[80.0_f64]);
        let row = crate::chart_generated::ChartRow::create(
            &mut b,
            &ChartRowArgs {
                label: Some(lbl),
                values: Some(vals),
                ..Default::default()
            },
        );
        let rows = b.create_vector(&[row]);

        let ref_values = b.create_vector(&[20.0_f64, 50.0_f64]);
        let ref_colors = b.create_vector(&[0xff00_00ff_u32, 0x00ff_00ff_u32]);
        let ref_styles = b.create_vector(&[0_u8, 0_u8]);
        let n0 = b.create_string("RefZero");
        let n1 = b.create_string("RefOne");
        let ref_names = b.create_vector(&[n0, n1]);
        let ref_widths = b.create_vector(&[0.0_f32, 4.0_f32]);

        let style = crate::chart_generated::ChartStyle::create(
            &mut b,
            &ChartStyleArgs {
                ref_width: 400.0,
                ref_height: 260.0,
                reference_values: Some(ref_values),
                reference_colors: Some(ref_colors),
                reference_styles: Some(ref_styles),
                reference_line_names: Some(ref_names),
                reference_line_widths: Some(ref_widths),
                ..Default::default()
            },
        );
        let snap = ChartSnapshot::create(
            &mut b,
            &ChartSnapshotArgs {
                layout: L::Columns,
                rows: Some(rows),
                style: Some(style),
                ..Default::default()
            },
        );
        crate::chart_generated::finish_chart_snapshot_buffer(&mut b, snap);

        let (shapes, _) = render_snapshot(b.finished_data(), None, 0.0, None);
        assert_shapes_finite(&shapes, "ref-lines-mixed-width");
        let red_line = shapes.iter().find_map(|s| match &s.shape {
            Shape::Path(p)
                if p.stroke.color
                    == egui::epaint::ColorMode::Solid(Color32::from_rgb(0xff, 0x00, 0x00)) =>
            {
                Some(p.stroke.width)
            }
            _ => None,
        });
        let green_line = shapes.iter().find_map(|s| match &s.shape {
            Shape::Path(p)
                if p.stroke.color
                    == egui::epaint::ColorMode::Solid(Color32::from_rgb(0x00, 0xff, 0x00)) =>
            {
                Some(p.stroke.width)
            }
            _ => None,
        });
        assert_eq!(
            red_line,
            Some(1.0),
            "index 0 with width=0.0 falls back to 1.0"
        );
        assert_eq!(green_line, Some(4.0), "index 1 keeps exact width=4.0");

        // Now inject NaN at index 0 in reference_values: index 0 must be skipped while index 1
        // keeps its green color, 4.0 width, and RefOne label.
        let mut chart = decode_chart(b.finished_data()).expect("valid chart");
        chart.style.reference_values = vec![f64::NAN, 50.0];
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let mut interaction = ChartInteraction::default();
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer::default(),
            &mut interaction,
            ChartTime {
                elapsed: 0.0,
                unix_seconds: 0.0,
            },
            None,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert_shapes_finite(&out.shapes, "ref-lines-nan-index-0");
        assert!(
            !out.shapes.iter().any(|s| match &s.shape {
                Shape::Path(p) =>
                    p.stroke.color
                        == egui::epaint::ColorMode::Solid(Color32::from_rgb(0xff, 0x00, 0x00)),
                _ => false,
            }),
            "NaN reference value at index 0 must be skipped"
        );
        let green_after_nan = out.shapes.iter().find_map(|s| match &s.shape {
            Shape::Path(p)
                if p.stroke.color
                    == egui::epaint::ColorMode::Solid(Color32::from_rgb(0x00, 0xff, 0x00)) =>
            {
                Some(p.stroke.width)
            }
            _ => None,
        });
        assert_eq!(green_after_nan, Some(4.0));
        assert!(out.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Text(text) if text.galley.job.text == "RefOne"
        )));
    }

    #[test]
    fn funnel_gauge_and_pictorial_emit_finite_shapes_for_non_finite_row_values() {
        let nan_rows = vec![
            Row {
                label: "A".to_owned(),
                values: vec![Some(f64::NAN), Some(f64::INFINITY)],
                ..Row::default()
            },
            Row {
                label: "B".to_owned(),
                values: vec![Some(45.0), Some(f64::NEG_INFINITY)],
                ..Row::default()
            },
            Row {
                label: "C".to_owned(),
                values: vec![Some(f64::INFINITY), Some(20.0)],
                ..Row::default()
            },
        ];

        for (name, layout, summary) in [
            ("Funnel", L::Funnel, ""),
            ("SymmetricFunnel", L::SymmetricFunnel, ""),
            ("Gauge", L::Gauge, ""),
            ("GaugeSum", L::Gauge, "sum"),
            ("Waterball", L::Waterball, ""),
            ("Pictorial", L::Pictorial, ""),
        ] {
            let s = crate::Style {
                labels: true,
                gauge_show_pointer: true,
                gauge_show_value: true,
                gauge_show_percent: true,
                gauge_show_scale: true,
                gauge_ticks: true,
                gauge_summary: summary.to_owned(),
                ..crate::Style::default()
            };
            let chart = Chart {
                layout,
                rows: nan_rows.clone(),
                series: vec![
                    crate::Series {
                        label: "S0".to_owned(),
                        color: 0x38a2_f4ff,
                        ..crate::Series::default()
                    },
                    crate::Series {
                        label: "S1".to_owned(),
                        color: 0x42d3_c1ff,
                        ..crate::Series::default()
                    },
                ],
                style: s,
                ..Chart::default()
            };
            let ctx = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(egui::LayerId::background());
            let mut interaction = ChartInteraction::default();
            draw_interactive(
                &painter,
                &chart,
                rect,
                ChartPointer::default(),
                &mut interaction,
                ChartTime {
                    elapsed: 0.0,
                    unix_seconds: 0.0,
                },
                None,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            assert_shapes_finite(&out.shapes, name);
        }
    }

    #[test]
    fn line_area_scatter_bubbles_and_radar_emit_finite_shapes_for_non_finite_rows() {
        let non_finite_rows = vec![
            Row {
                label: "A".to_owned(),
                x: Some(f64::NAN),
                values: vec![Some(f64::NAN), Some(f64::INFINITY)],
                ..Row::default()
            },
            Row {
                label: "B".to_owned(),
                x: Some(f64::INFINITY),
                values: vec![Some(f64::NEG_INFINITY), Some(f64::NAN)],
                ..Row::default()
            },
            Row {
                label: "C".to_owned(),
                x: Some(f64::NEG_INFINITY),
                values: vec![Some(f64::NAN), Some(f64::INFINITY)],
                ..Row::default()
            },
        ];
        let mixed_rows = vec![
            Row {
                label: "A".to_owned(),
                x: Some(f64::NAN),
                values: vec![Some(f64::NAN), Some(15.0)],
                ..Row::default()
            },
            Row {
                label: "B".to_owned(),
                x: Some(2.0),
                values: vec![Some(45.0), Some(f64::INFINITY)],
                ..Row::default()
            },
            Row {
                label: "C".to_owned(),
                x: Some(4.0),
                values: vec![Some(f64::NEG_INFINITY), Some(20.0)],
                ..Row::default()
            },
        ];

        for (case_name, rows) in [("all-nonfinite", &non_finite_rows), ("mixed", &mixed_rows)] {
            for (name, layout) in [
                ("Line", L::Line),
                ("Area", L::Area),
                ("Scatter", L::Scatter),
                ("Bubbles", L::Bubbles),
                ("Radar", L::Radar),
                ("Path", L::Path),
                ("Rain", L::Rain),
            ] {
                let chart = Chart {
                    layout,
                    rows: rows.clone(),
                    series: vec![
                        crate::Series {
                            label: "S0".to_owned(),
                            color: 0x38a2_f4ff,
                            ..crate::Series::default()
                        },
                        crate::Series {
                            label: "S1".to_owned(),
                            color: 0x42d3_c1ff,
                            ..crate::Series::default()
                        },
                    ],
                    style: crate::Style {
                        labels: true,
                        points: true,
                        ..crate::Style::default()
                    },
                    ..Chart::default()
                };
                let ctx = egui::Context::default();
                let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                let painter = ctx.layer_painter(egui::LayerId::background());
                let mut interaction = ChartInteraction::default();
                draw_interactive(
                    &painter,
                    &chart,
                    rect,
                    ChartPointer::default(),
                    &mut interaction,
                    ChartTime {
                        elapsed: 0.0,
                        unix_seconds: 0.0,
                    },
                    None,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                let label = format!("{case_name}/{name}");
                assert_shapes_finite(&out.shapes, &label);
            }
        }
    }

    #[test]
    fn all_chart_layouts_and_animation_elapsed_resist_non_finite_and_extreme_times() {
        let mut interaction = ChartInteraction::default();
        let probe_chart = Chart {
            layout: L::PathAnimation,
            style: crate::Style {
                animate: true,
                ..crate::Style::default()
            },
            ..Chart::default()
        };
        assert_eq!(interaction.animation_elapsed(&probe_chart, f64::NAN), 0.0);
        assert_eq!(
            interaction.animation_elapsed(&probe_chart, f64::INFINITY),
            0.0
        );
        assert!(interaction.animation_elapsed(&probe_chart, 2.5).is_finite());

        let rows = vec![
            Row {
                label: "A".to_owned(),
                x: Some(1.0),
                values: vec![Some(10.0), Some(20.0)],
                start: Some(0.0),
                end: Some(5.0),
                ..Row::default()
            },
            Row {
                label: "B".to_owned(),
                x: Some(2.0),
                values: vec![Some(30.0), Some(15.0)],
                start: Some(2.0),
                end: Some(8.0),
                ..Row::default()
            },
            Row {
                label: "C".to_owned(),
                x: Some(3.0),
                values: vec![Some(25.0), Some(40.0)],
                start: Some(4.0),
                end: Some(10.0),
                ..Row::default()
            },
        ];
        for &layout in L::ENUM_VALUES {
            for &t in &[
                f64::NAN,
                f64::INFINITY,
                f64::NEG_INFINITY,
                1e308,
                -1e308,
                1.25,
            ] {
                let chart = Chart {
                    layout,
                    rows: rows.clone(),
                    series: vec![
                        crate::Series {
                            label: "S0".to_owned(),
                            color: 0x38a2_f4ff,
                            ..crate::Series::default()
                        },
                        crate::Series {
                            label: "S1".to_owned(),
                            color: 0x42d3_c1ff,
                            ..crate::Series::default()
                        },
                    ],
                    style: crate::Style {
                        animate: true,
                        labels: true,
                        points: true,
                        duration: 0.1,
                        flow_enabled: true,
                        flow_speed: 20.0,
                        path_loop: true,
                        dynamic_top_dot: true,
                        bar_bubble_period: 0.1,
                        bar_bubble_animation: true,
                        bar_texture_animation: true,
                        pie_decoration_show: true,
                        pie_decoration_speed: 100.0,
                        water_outline_distance: f32::NEG_INFINITY,
                        water_outline_width: f32::NAN,
                        ..crate::Style::default()
                    },
                    ..Chart::default()
                };
                let ctx = egui::Context::default();
                let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                let painter = ctx.layer_painter(egui::LayerId::background());
                let mut state = ChartInteraction::default();
                draw_interactive(
                    &painter,
                    &chart,
                    rect,
                    ChartPointer::default(),
                    &mut state,
                    ChartTime {
                        elapsed: t,
                        unix_seconds: t,
                    },
                    None,
                );
                let mut out = ctx.end_pass();
                out.textures_delta.clear();
                let label = format!("{layout:?}@{t:?}");
                assert_shapes_finite(&out.shapes, &label);
            }
        }
    }

    #[test]
    fn bar_shape_circle_top_cap_percent_denominator_and_per_series_line_overrides_render() {
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let render = |chart: &Chart| {
            let ctx = egui::Context::default();
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(egui::LayerId::background());
            let mut state = ChartInteraction::default();
            draw_interactive(
                &painter,
                chart,
                rect,
                ChartPointer::default(),
                &mut state,
                ChartTime {
                    elapsed: 0.0,
                    unix_seconds: 0.0,
                },
                None,
            );
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            assert_shapes_finite(&out.shapes, "parity_native_render");
            out.shapes
        };

        // 1. Triangle & InvertedTriangle bar shapes + TopShapeType::Circle
        let bar_chart = |bar_shape: BarShape, top_circle: bool| Chart {
            layout: L::Columns,
            rows: vec![Row {
                label: "A".to_owned(),
                values: vec![Some(60.0)],
                ..Row::default()
            }],
            series: vec![crate::Series {
                label: "S1".to_owned(),
                color: 0x38a2_f4ff,
                ..crate::Series::default()
            }],
            style: crate::Style {
                bar_shape,
                bar_top_shape: top_circle,
                bar_top_shape_type: TopShapeType::Circle,
                bar_top_radius: 7.5,
                bar_top_follow_color: false,
                bar_top_color: 0xffaa_00ff,
                ..crate::Style::default()
            },
            ..Chart::default()
        };
        let tri_shapes = render(&bar_chart(BarShape::Triangle, true));
        assert!(
            tri_shapes.iter().any(|s| match &s.shape {
                Shape::Path(path) => path.points.len() == 3 && path.closed,
                _ => false,
            }),
            "BarShape::Triangle should emit a closed 3-point polygon"
        );
        assert!(
            tri_shapes.iter().any(|s| match &s.shape {
                Shape::Circle(circle) => {
                    circle.fill == Color32::from_rgb(255, 170, 0) && circle.radius > 3.0
                }
                _ => false,
            }),
            "TopShapeType::Circle should emit a filled circle cap"
        );
        let inv_shapes = render(&bar_chart(BarShape::InvertedTriangle, false));
        assert!(
            inv_shapes.iter().any(|s| match &s.shape {
                Shape::Path(path) => path.points.len() == 3 && path.closed,
                _ => false,
            }),
            "BarShape::InvertedTriangle should emit a closed 3-point polygon"
        );

        // 2. PercentDenominatorMode::Max & Custom
        let percent_rows = vec![
            Row {
                label: "Small".to_owned(),
                values: vec![Some(50.0)],
                ..Row::default()
            },
            Row {
                label: "Large".to_owned(),
                values: vec![Some(100.0)],
                ..Row::default()
            },
        ];
        let max_denom = percent_denominator(
            &crate::Style {
                percent_denominator_mode: PercentDenominatorMode::Max,
                ..crate::Style::default()
            },
            &percent_rows,
            0,
            &[0],
        );
        assert_eq!(max_denom, 100.0);
        let custom_denom = percent_denominator(
            &crate::Style {
                percent_denominator_mode: PercentDenominatorMode::Custom,
                percent_denominator_custom: 200.0,
                ..crate::Style::default()
            },
            &percent_rows,
            0,
            &[0],
        );
        assert_eq!(custom_denom, 200.0);

        let percent_chart = Chart {
            layout: L::PercentColumns,
            rows: percent_rows,
            series: vec![crate::Series {
                label: "S1".to_owned(),
                color: 0x38a2_f4ff,
                ..crate::Series::default()
            }],
            style: crate::Style {
                labels: true,
                precision: 0,
                unit: "%".to_owned(),
                percent_denominator_mode: PercentDenominatorMode::Custom,
                percent_denominator_custom: 200.0,
                ..crate::Style::default()
            },
            ..Chart::default()
        };
        let percent_shapes = render(&percent_chart);
        let texts: Vec<_> = percent_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        assert!(
            texts.contains(&"25%") && texts.contains(&"50%"),
            "Custom denominator 200 should label 50 as 25% and 100 as 50%, got: {texts:?}"
        );

        // 3. Per-series line overrides (smooth, width, point shape & size)
        let line_chart = Chart {
            layout: L::Line,
            rows: vec![
                Row {
                    label: "A".to_owned(),
                    values: vec![Some(10.0), Some(30.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".to_owned(),
                    values: vec![Some(40.0), Some(20.0)],
                    ..Row::default()
                },
                Row {
                    label: "C".to_owned(),
                    values: vec![Some(20.0), Some(50.0)],
                    ..Row::default()
                },
            ],
            series: vec![
                crate::Series {
                    label: "Sharp".to_owned(),
                    color: 0xff00_00ff,
                    smooth_override: Some(false),
                    line_width_override: Some(1.0),
                    point_shape_override: Some(PointShape::Triangle),
                    point_radius_override: Some(5.0),
                    ..crate::Series::default()
                },
                crate::Series {
                    label: "Smooth".to_owned(),
                    color: 0x00ff_00ff,
                    smooth_override: Some(true),
                    line_width_override: Some(6.0),
                    point_shape_override: Some(PointShape::Arrow),
                    point_radius_override: Some(7.0),
                    ..crate::Series::default()
                },
            ],
            style: crate::Style {
                smooth: false,
                points: true,
                stroke: 2.0,
                ..crate::Style::default()
            },
            ..Chart::default()
        };
        let line_shapes = render(&line_chart);
        let mut saw_sharp_path = false;
        let mut saw_smooth_thick_path = false;
        let mut saw_triangle_marker = false;
        let mut saw_arrow_marker = false;
        for shape in &line_shapes {
            if let Shape::Path(path) = &shape.shape {
                if !path.closed
                    && path.stroke.color
                        == egui::epaint::ColorMode::Solid(Color32::from_rgb(255, 0, 0))
                {
                    saw_sharp_path = path.points.len() == 3;
                }
                if !path.closed
                    && path.stroke.color
                        == egui::epaint::ColorMode::Solid(Color32::from_rgb(0, 255, 0))
                {
                    saw_smooth_thick_path = path.points.len() > 10 && path.stroke.width > 3.0;
                }
                if path.closed
                    && path.fill == Color32::from_rgb(255, 0, 0)
                    && path.points.len() == 3
                {
                    saw_triangle_marker = true;
                }
                if path.closed
                    && path.fill == Color32::from_rgb(0, 255, 0)
                    && path.points.len() == 4
                {
                    saw_arrow_marker = true;
                }
            }
        }
        assert!(saw_sharp_path, "Series 0 should keep sharp 3-point path");
        assert!(
            saw_smooth_thick_path,
            "Series 1 should render interpolated thick smooth path"
        );
        assert!(
            saw_triangle_marker,
            "Series 0 should render Triangle markers"
        );
        assert!(saw_arrow_marker, "Series 1 should render Arrow markers");
    }

    #[test]
    fn short_cow_and_push_number_avoid_allocations_and_preserve_prefixes() {
        assert!(matches!(short_cow("", 0), std::borrow::Cow::Borrowed("")));
        assert_eq!(short_cow("abc", 0).as_ref(), "…");
        assert!(matches!(
            short_cow("abc", 3),
            std::borrow::Cow::Borrowed("abc")
        ));
        assert_eq!(short_cow("abcd", 3).as_ref(), "abc…");
        assert!(matches!(
            short_cow("中文测", 3),
            std::borrow::Cow::Borrowed("中文测")
        ));
        assert_eq!(short_cow("中文测试", 3).as_ref(), "中文测…");

        // Prefix containing '.', 'e', and '-0' must never interfere with push_number trimming
        let mut buf = String::with_capacity(64);
        buf.push_str("item.e  ");
        style::push_number(&mut buf, 1.50, 2, false);
        assert_eq!(buf, "item.e  1.5");

        buf.clear();
        buf.push_str("neg  ");
        style::push_number(&mut buf, -0.000_01, 2, false);
        assert_eq!(buf, "neg  0");

        buf.clear();
        style::push_number(&mut buf, 1.25e11, 2, false);
        assert_eq!(buf, "1.25e11");
    }
}
