use flatbuffers::VerifierOptions;

use crate::control_generated::{self as wire, ControlKind};

const MAX_BYTES: usize = 1024 * 1024;
const MAX_ITEMS: usize = 128;
const MAX_TEXT: usize = 4096;

#[derive(Debug, Clone)]
pub struct Item {
    pub label: String,
    pub depth: u8,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub color: u32,
}

#[derive(Debug, Clone)]
pub struct Control {
    pub kind: ControlKind,
    pub label: String,
    pub value: String,
    pub unit: String,
    pub items: Vec<Item>,
    pub active: usize,
    pub checked: bool,
    pub min: f64,
    pub max: f64,
    pub number: f64,
    pub foreground: u32,
    pub background: u32,
    pub accent: u32,
    pub design_width: f32,
    pub design_height: f32,
    pub year: u16,
    pub month: u8,
    pub first_weekday: u8,
    pub days_in_month: u8,
    pub today: u8,
    pub visible: bool,
    pub style: Option<ControlStyleData>,
}

/// 山海鲸样式字段（选项框/按钮通用），由 DTCT 快照解码。
#[derive(Debug, Clone)]
pub struct ControlStyleData {
    pub font_size: f32,
    pub text_color: u32,
    pub align: u8,
    pub line_color: u32,
    pub line_width: f32,
    pub radius: f32,
    pub bg_color: u32,
    pub padding: f32,
    pub glow_color: u32,
    pub glow_blur: f32,
    pub glow_offset_x: f32,
    pub glow_offset_y: f32,
}

fn text(value: Option<&str>) -> String {
    value.unwrap_or_default().chars().take(MAX_TEXT).collect()
}

fn finite(value: f32, fallback: f32) -> f32 {
    if value.is_finite() { value } else { fallback }
}

/// Verify and decode a bounded `DTCT` FlatBuffers snapshot.
///
/// # Errors
/// Returns an error when the buffer or its control kind is invalid.
pub fn decode_control(bytes: &[u8]) -> Result<Control, String> {
    if !(8..=MAX_BYTES).contains(&bytes.len())
        || !wire::control_snapshot_buffer_has_identifier(bytes)
    {
        return Err("无效的 DTCT 控件快照".into());
    }
    let options = VerifierOptions {
        max_depth: 8,
        max_tables: MAX_ITEMS + 1,
        max_apparent_size: MAX_BYTES,
        ..VerifierOptions::default()
    };
    let snapshot = wire::root_as_control_snapshot_with_opts(&options, bytes)
        .map_err(|error| format!("无效的控件数据：{error}"))?;
    if snapshot.kind().variant_name().is_none() {
        return Err("无法识别控件类型".into());
    }
    let numeric = |value: f64, fallback: f64| if value.is_finite() { value } else { fallback };
    let min = numeric(snapshot.min(), 0.0).clamp(-1.0e12, 1.0e12);
    let max = numeric(snapshot.max(), 100.0).clamp(min, 1.0e12);
    Ok(Control {
        kind: snapshot.kind(),
        label: text(snapshot.label()),
        value: text(snapshot.value()),
        unit: text(snapshot.unit()),
        items: snapshot
            .items()
            .into_iter()
            .flatten()
            .take(MAX_ITEMS)
            .map(|item| Item {
                label: text(item.label()),
                depth: item.depth().min(8),
                x: finite(item.x(), 0.0),
                y: finite(item.y(), 0.0),
                width: finite(item.width(), 0.0),
                height: finite(item.height(), 0.0),
                color: item.color(),
            })
            .collect(),
        active: snapshot.active() as usize,
        checked: snapshot.checked(),
        min,
        max,
        number: numeric(snapshot.number(), min).clamp(min, max),
        foreground: snapshot.foreground(),
        background: snapshot.background(),
        accent: snapshot.accent(),
        design_width: finite(snapshot.design_width(), 240.0).clamp(16.0, 4096.0),
        design_height: finite(snapshot.design_height(), 48.0).clamp(16.0, 4096.0),
        year: snapshot.year(),
        month: snapshot.month().clamp(1, 12),
        first_weekday: snapshot.first_weekday().min(6),
        days_in_month: snapshot.days_in_month().clamp(1, 31),
        today: snapshot.today().min(31),
        visible: snapshot.visible(),
        style: snapshot.style().map(|style| ControlStyleData {
            font_size: finite(style.font_size(), 12.0),
            text_color: style.text_color(),
            align: style.align(),
            line_color: style.line_color(),
            line_width: finite(style.line_width(), 1.0),
            radius: finite(style.radius(), 0.0),
            bg_color: style.bg_color(),
            padding: finite(style.padding(), 0.0),
            glow_color: style.glow_color(),
            glow_blur: finite(style.glow_blur(), 0.0),
            glow_offset_x: finite(style.glow_offset_x(), 0.0),
            glow_offset_y: finite(style.glow_offset_y(), 0.0),
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_generated::{
        ControlItem, ControlItemArgs, ControlSnapshot, ControlSnapshotArgs,
        finish_control_snapshot_buffer,
    };

    fn sample(kind: ControlKind) -> Vec<u8> {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let label = builder.create_string("生产区");
        let item = ControlItem::create(
            &mut builder,
            &ControlItemArgs {
                label: Some(label),
                x: 30.0,
                y: 40.0,
                width: 100.0,
                height: 80.0,
                ..Default::default()
            },
        );
        let items = builder.create_vector(&[item]);
        let root = ControlSnapshot::create(
            &mut builder,
            &ControlSnapshotArgs {
                kind,
                label: Some(label),
                items: Some(items),
                number: 125.0,
                min: 0.0,
                max: 100.0,
                year: 2026,
                month: 11,
                first_weekday: 0,
                days_in_month: 30,
                today: 27,
                ..Default::default()
            },
        );
        finish_control_snapshot_buffer(&mut builder, root);
        builder.finished_data().to_vec()
    }

    #[test]
    fn verifies_binary_and_clamps_values() {
        assert!(decode_control(b"not a flatbuffer").is_err());
        let control = decode_control(&sample(ControlKind::Twin2d)).expect("valid control");
        assert_eq!(control.items[0].label, "生产区");
        assert_eq!(control.number, 100.0);
        assert_eq!(control.items[0].width, 100.0);
        let mut wrong_id = sample(ControlKind::Button);
        wrong_id[4..8].copy_from_slice(b"DTCH");
        assert!(decode_control(&wrong_id).is_err());
    }

    #[test]
    fn paints_each_supported_kind() {
        let ctx = bevy_egui::egui::Context::default();
        let rect = bevy_egui::egui::Rect::from_min_size(
            bevy_egui::egui::Pos2::ZERO,
            bevy_egui::egui::vec2(480.0, 320.0),
        );
        for value in ControlKind::ENUM_MIN..=ControlKind::ENUM_MAX {
            let kind = ControlKind(value);
            let control = decode_control(&sample(kind)).expect("valid control kind");
            ctx.begin_pass(bevy_egui::egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            crate::paint::draw(&ctx, &control, rect);
            let mut frame = ctx.end_pass();
            assert!(!frame.shapes.is_empty(), "{kind:?}");
            frame.textures_delta.clear();
        }
    }

    #[test]
    fn respects_parent_clip() {
        use bevy_egui::egui::{self, pos2, vec2};
        let ctx = egui::Context::default();
        let viewport = egui::Rect::from_min_size(egui::Pos2::ZERO, vec2(400.0, 300.0));
        let clip = egui::Rect::from_min_size(pos2(20.0, 30.0), vec2(60.0, 50.0));
        let control = decode_control(&sample(ControlKind::Twin2d)).expect("valid control");
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(viewport),
            ..Default::default()
        });
        let painter = ctx
            .layer_painter(egui::LayerId::background())
            .with_clip_rect(clip);
        crate::paint::draw_with_painter(&painter, &control, viewport);
        let mut frame = ctx.end_pass();
        assert!(!frame.shapes.is_empty());
        assert!(
            frame
                .shapes
                .iter()
                .all(|shape| clip.contains_rect(shape.clip_rect))
        );
        frame.textures_delta.clear();
    }

    #[test]
    fn applies_canvas_appearance_to_controls() {
        use bevy_egui::egui::{self, Color32, Shape, vec2};
        let ctx = egui::Context::default();
        let rect = egui::Rect::from_min_size(egui::Pos2::ZERO, vec2(240.0, 48.0));
        let control = decode_control(&sample(ControlKind::Dropdown)).expect("valid control");
        let background = Color32::from_rgb(34, 51, 68);
        let border = Color32::from_rgb(102, 119, 136);
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        crate::paint::draw_styled(
            &painter,
            &control,
            rect,
            Some(&crate::paint::ControlPaintStyle {
                background: Some(background),
                border_color: border,
                border_width: 3.0,
                corner_radius: 8.0,
                font_size: 18.0,
            }),
        );
        let mut frame = ctx.end_pass();
        assert!(frame.shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Rect(value) if value.fill == background
        )));
        assert!(frame.shapes.iter().any(|shape| matches!(
            &shape.shape, Shape::Rect(value) if value.stroke.color == border && value.stroke.width == 3.0
        )));
        frame.textures_delta.clear();
    }
}
