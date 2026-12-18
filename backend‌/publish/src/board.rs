use digitaltwin_scene::{Scene, SceneCuboid};
use wasm_bindgen::JsValue;
use web_sys::CanvasRenderingContext2d;

const WORLD_WIDTH: f64 = 16.0;
const WORLD_HEIGHT: f64 = 9.0;
const VIEWPORT_FILL: f64 = 0.9;
const SELECTION_COLOR: &str = "#e2f5ba";

pub(crate) struct Style<'a> {
    pub fill_canvas: bool,
    pub grid: bool,
    pub background: Option<&'a str>,
}

pub(crate) fn draw(
    context: &CanvasRenderingContext2d,
    canvas_width: f64,
    canvas_height: f64,
    scene: &Scene,
    selected_index: Option<usize>,
    style: Style<'_>,
) -> Result<(), JsValue> {
    let fill = if style.fill_canvas {
        1.0
    } else {
        VIEWPORT_FILL
    };
    let scale = fill * (canvas_width / WORLD_WIDTH).min(canvas_height / WORLD_HEIGHT);
    let width = WORLD_WIDTH * scale;
    let height = WORLD_HEIGHT * scale;
    let center_x = canvas_width * 0.5;
    let center_y = canvas_height * 0.5;
    let left = center_x - width * 0.5;
    let top = center_y - height * 0.5;

    context.set_fill_style_str("#0d1116");
    context.fill_rect(0.0, 0.0, canvas_width, canvas_height);
    if let Some(background) = style.background {
        context.set_fill_style_str(background);
    } else {
        let surface = context.create_linear_gradient(left, top, left, top + height);
        surface.add_color_stop(0.0, "#1a242c")?;
        surface.add_color_stop(1.0, "#141c25")?;
        context.set_fill_style_canvas_gradient(&surface);
    }
    context.fill_rect(left, top, width, height);

    context.save();
    context.begin_path();
    context.rect(left, top, width, height);
    context.clip();

    if style.grid {
        draw_grid(context, left, top, scale);
    }
    for (index, cuboid) in scene.cuboids.iter().enumerate() {
        draw_rectangle(
            context,
            center_x,
            center_y,
            scale,
            cuboid,
            selected_index == Some(index),
        );
    }
    context.restore();

    context.set_line_width(1.0);
    context.set_stroke_style_str("#3f4f5e");
    context.stroke_rect(left, top, width, height);
    Ok(())
}

fn draw_grid(context: &CanvasRenderingContext2d, left: f64, top: f64, scale: f64) {
    let right = left + WORLD_WIDTH * scale;
    let bottom = top + WORLD_HEIGHT * scale;
    let center_x = (left + right) * 0.5;
    let center_y = (top + bottom) * 0.5;
    context.begin_path();
    for column in (-7..=7).filter(|column| *column != 0) {
        let x = center_x + f64::from(column) * scale;
        context.move_to(x, top);
        context.line_to(x, bottom);
    }
    for row in (-4..=4).filter(|row| *row != 0) {
        let y = center_y + f64::from(row) * scale;
        context.move_to(left, y);
        context.line_to(right, y);
    }
    context.set_line_width(0.75);
    context.set_stroke_style_str("rgba(133,166,189,0.13)");
    context.stroke();

    context.begin_path();
    context.move_to(center_x, top);
    context.line_to(center_x, bottom);
    context.move_to(left, center_y);
    context.line_to(right, center_y);
    context.set_line_width(1.0);
    context.set_stroke_style_str("rgba(133,166,189,0.25)");
    context.stroke();
}

fn draw_rectangle(
    context: &CanvasRenderingContext2d,
    center_x: f64,
    center_y: f64,
    scale: f64,
    cuboid: &SceneCuboid,
    selected: bool,
) {
    let width = f64::from(cuboid.size[0]) * scale;
    let height = f64::from(cuboid.size[2]) * scale;
    let x = center_x + f64::from(cuboid.center[0]) * scale - width * 0.5;
    let y = center_y + f64::from(cuboid.center[2]) * scale - height * 0.5;
    let [red, green, blue] = cuboid.color.map(|value| (value * 255.0).round() as u8);
    context.set_fill_style_str(&format!("rgb({red},{green},{blue})"));
    context.fill_rect(x, y, width, height);

    if selected {
        context.set_line_width(1.5);
        context.set_stroke_style_str(SELECTION_COLOR);
        context.stroke_rect(x, y, width, height);
        context.set_fill_style_str(SELECTION_COLOR);
        let handle = (scale * 0.12)
            .clamp(3.0, 6.0)
            .min(width * 0.3)
            .min(height * 0.3);
        for (corner_x, corner_y) in [
            (x, y),
            (x + width, y),
            (x, y + height),
            (x + width, y + height),
        ] {
            context.fill_rect(
                corner_x - handle * 0.5,
                corner_y - handle * 0.5,
                handle,
                handle,
            );
        }
    }
}
