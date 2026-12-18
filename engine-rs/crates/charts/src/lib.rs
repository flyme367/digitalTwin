//! Binary chart input and the DigitalTwin Bevy renderer.

pub(crate) use digitaltwin_protocol::chart_generated;
#[cfg(any(test, all(target_arch = "wasm32", target_os = "unknown")))]
mod compositing;
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
mod export;
mod model;

const CJK_FONT: &str = "workspace-cjk";

/// Registers the bundled chart font as both a fallback and an explicit font family.
#[must_use]
pub fn canvas_fonts(bytes: Vec<u8>) -> egui::FontDefinitions {
    use egui::{FontData, FontDefinitions, FontFamily};

    let mut fonts = FontDefinitions::default();
    fonts
        .font_data
        .insert(CJK_FONT.into(), FontData::from_owned(bytes).into());
    for family in [FontFamily::Proportional, FontFamily::Monospace] {
        fonts
            .families
            .entry(family)
            .or_default()
            .push(CJK_FONT.into());
    }
    let mut cjk = fonts.families[&FontFamily::Proportional].clone();
    cjk.rotate_right(1);
    fonts
        .families
        .insert(FontFamily::Name(CJK_FONT.into()), cjk);
    fonts
}

pub use chart_generated::{
    AxisLabelPos, AxisValueFormat, Bar3dShape, BarShape, CalendarPeriod, ChartLayout, ChartTheme,
    ColorConditionOp, GaugeAxisShape, GaugePointerType, LabelPosition, LegendMarker,
    LegendPosition, LineStyle, PercentDenominatorMode, PieDecorationType, PointShape,
    RotationDirection, SymbolShape, TopShapeType, WaterShape, XAxisPosition,
};
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub use compositing::ChartCompositingPlugin;
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub use export::ChartExportPlugin;
pub use model::{Chart, ColorCondition, GaugeSection, Row, Series, Style, Tick, decode_chart};

#[cfg(all(feature = "browser", target_arch = "wasm32", target_os = "unknown"))]
mod browser;
pub mod paint;
