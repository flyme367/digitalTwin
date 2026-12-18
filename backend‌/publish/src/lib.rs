//! Browser canvas entry point for the workspace scene renderer.

mod board;
mod project;
mod scene;

#[rustfmt::skip]
mod workspace_scene_generated;

use digitaltwin_scene::Scene;
use wasm_bindgen::{JsCast, prelude::*};
use web_sys::{CanvasRenderingContext2d, HtmlCanvasElement};

use project::{Point3, Projection, clip_polygon};

const FACES: [([usize; 4], Point3); 6] = [
    ([1, 0, 3, 2], Point3::new(0.0, 0.0, -1.0)),
    ([4, 5, 6, 7], Point3::new(0.0, 0.0, 1.0)),
    ([0, 4, 7, 3], Point3::new(-1.0, 0.0, 0.0)),
    ([5, 1, 2, 6], Point3::new(1.0, 0.0, 0.0)),
    ([3, 7, 6, 2], Point3::new(0.0, 1.0, 0.0)),
    ([0, 1, 5, 4], Point3::new(0.0, -1.0, 0.0)),
];

const CUBE_CORNERS: [[f64; 3]; 8] = [
    [-1.0, -1.0, -1.0],
    [1.0, -1.0, -1.0],
    [1.0, 1.0, -1.0],
    [-1.0, 1.0, -1.0],
    [-1.0, -1.0, 1.0],
    [1.0, -1.0, 1.0],
    [1.0, 1.0, 1.0],
    [-1.0, 1.0, 1.0],
];

/// Draws a verified `DTWS` FlatBuffers scene snapshot.
/// Selection uses the original cuboid indices. The default viewport shows a grid
/// and fits the board inside the canvas. A zero-sized canvas is skipped.
///
/// # Errors
/// Returns a JavaScript error if the snapshot is invalid or the canvas is unavailable.
#[wasm_bindgen]
pub fn render_scene(
    canvas: &HtmlCanvasElement,
    scene_bytes: &[u8],
    selected_index: Option<usize>,
    fill_board: Option<bool>,
    grid: Option<bool>,
) -> Result<(), JsValue> {
    let grid = grid.unwrap_or(true);
    let decoded =
        scene::parse(scene_bytes, selected_index).map_err(|error| JsValue::from_str(&error))?;
    let width = f64::from(canvas.client_width());
    let height = f64::from(canvas.client_height());
    if width == 0.0 || height == 0.0 {
        return Ok(());
    }

    let pixel_ratio = web_sys::window()
        .map_or(1.0, |window| window.device_pixel_ratio())
        .clamp(0.5, 2.0)
        .min(4096.0 / width.max(height));
    let pixel_width = (width * pixel_ratio).round().max(1.0) as u32;
    let pixel_height = (height * pixel_ratio).round().max(1.0) as u32;
    if canvas.width() != pixel_width || canvas.height() != pixel_height {
        canvas.set_width(pixel_width);
        canvas.set_height(pixel_height);
    }

    let context = canvas
        .get_context("2d")?
        .and_then(|context| context.dyn_into::<CanvasRenderingContext2d>().ok())
        .ok_or_else(|| JsValue::from_str("2D canvas context is unavailable"))?;
    context.set_transform(
        f64::from(pixel_width) / width,
        0.0,
        0.0,
        f64::from(pixel_height) / height,
        0.0,
        0.0,
    )?;
    match decoded.view {
        scene::View::Board => board::draw(
            &context,
            width,
            height,
            &decoded.scene,
            decoded.selected_index,
            board::Style {
                fill_canvas: fill_board.unwrap_or(false),
                grid,
                background: decoded.background,
            },
        )?,
        scene::View::Scene => {
            draw_background(&context, width, height)?;
            let projection = Projection::new(&decoded.scene.camera, width, height);
            if grid {
                draw_grid(&context, &projection);
            }
            draw_cuboids(
                &context,
                &projection,
                &decoded.scene,
                decoded.selected_index,
            );
        }
    }
    Ok(())
}

fn draw_background(
    context: &CanvasRenderingContext2d,
    width: f64,
    height: f64,
) -> Result<(), JsValue> {
    let background = context.create_linear_gradient(0.0, 0.0, 0.0, height);
    background.add_color_stop(0.0, "#151b23")?;
    background.add_color_stop(1.0, "#101418")?;
    context.set_fill_style_canvas_gradient(&background);
    context.fill_rect(0.0, 0.0, width, height);

    let glow = context.create_radial_gradient(
        width * 0.48,
        height * 0.53,
        0.0,
        width * 0.48,
        height * 0.53,
        width.max(height) * 0.66,
    )?;
    glow.add_color_stop(0.0, "rgba(80,105,125,0.24)")?;
    glow.add_color_stop(1.0, "rgba(80,105,125,0)")?;
    context.set_fill_style_canvas_gradient(&glow);
    context.fill_rect(0.0, 0.0, width, height);
    Ok(())
}

fn draw_grid(context: &CanvasRenderingContext2d, projection: &Projection) {
    const GRID_RADIUS: i32 = 32;
    let extent = f64::from(GRID_RADIUS);

    for major in [false, true] {
        context.begin_path();
        for line in (-GRID_RADIUS..=GRID_RADIUS).filter(|line| (line % 5 == 0) == major) {
            let offset = f64::from(line);
            for [start, end] in [
                [
                    Point3::new(offset, 0.0, -extent),
                    Point3::new(offset, 0.0, extent),
                ],
                [
                    Point3::new(-extent, 0.0, offset),
                    Point3::new(extent, 0.0, offset),
                ],
            ] {
                if let Some([from, to]) = projection.project_segment(start, end) {
                    context.move_to(from[0], from[1]);
                    context.line_to(to[0], to[1]);
                }
            }
        }

        let (width, color) = if major {
            (0.9, "rgba(129,158,179,0.22)")
        } else {
            (0.6, "rgba(129,158,179,0.14)")
        };
        context.set_line_width(width);
        context.set_stroke_style_str(color);
        context.stroke();
    }
}

struct VisibleFace {
    vertices: Vec<Point3>,
    depth: f64,
    shade: f64,
    color: [f32; 3],
    selected: bool,
}

fn draw_cuboids(
    context: &CanvasRenderingContext2d,
    projection: &Projection,
    scene: &Scene,
    selected_index: Option<usize>,
) {
    let light = Point3::new(-0.35, 0.85, 0.4).normalized();
    let mut faces = Vec::with_capacity(scene.cuboids.len() * 3);
    for (index, cuboid) in scene.cuboids.iter().enumerate() {
        let center = Point3::from(cuboid.center);
        let half_size = Point3::from(cuboid.size) * 0.5;
        let corners = CUBE_CORNERS.map(|sign| {
            center
                + Point3::new(
                    sign[0] * half_size.x,
                    sign[1] * half_size.y,
                    sign[2] * half_size.z,
                )
        });
        let from_center = projection.position - center;
        let camera_inside = from_center.x.abs() < half_size.x
            && from_center.y.abs() < half_size.y
            && from_center.z.abs() < half_size.z;

        for (indices, normal) in FACES {
            if !camera_inside && (projection.position - corners[indices[0]]).dot(normal) <= 0.0 {
                continue;
            }

            let world_face = indices.map(|corner| projection.view_space(corners[corner]));
            let vertices = clip_polygon(&world_face);
            if vertices.len() < 3 {
                continue;
            }

            let depth = vertices.iter().map(|point| point.z).sum::<f64>() / vertices.len() as f64;
            let selected = selected_index == Some(index);
            faces.push(VisibleFace {
                vertices,
                depth,
                shade: 0.60 + normal.dot(light).max(0.0) * 0.45 + f64::from(selected) * 0.08,
                color: cuboid.color,
                selected,
            });
        }
    }

    // Paint the farthest surfaces first so nearer faces cover them.
    faces.sort_by(|left, right| right.depth.total_cmp(&left.depth));
    context.set_line_join("round");
    for face in faces {
        context.begin_path();
        for (index, vertex) in face.vertices.into_iter().enumerate() {
            let [x, y] = projection.project(vertex);
            if index == 0 {
                context.move_to(x, y);
            } else {
                context.line_to(x, y);
            }
        }
        context.close_path();

        let color = face
            .color
            .map(|value| (f64::from(value) * 255.0 * face.shade).clamp(0.0, 255.0) as u8);
        context.set_fill_style_str(&format!("rgb({},{},{})", color[0], color[1], color[2]));
        context.fill();

        let (width, stroke) = if face.selected {
            (1.75, "#e2f5ba")
        } else {
            (0.6, "rgba(8,16,23,0.38)")
        };
        context.set_line_width(width);
        context.set_stroke_style_str(stroke);
        context.stroke();
    }
}
