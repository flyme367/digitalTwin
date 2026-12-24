//! JavaScript entry points for the legacy 3D demo and unified Shanhaibi Bevy renderer.

mod binary_upload;
mod external_textures;
#[cfg(all(target_arch = "wasm32", target_os = "unknown", feature = "map2d"))]
mod map2d_loader;
#[cfg(all(
    target_arch = "wasm32",
    target_os = "unknown",
    feature = "publish-realtime"
))]
mod realtime_wasm;
mod telemetry_buffer;
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub mod twin_canvas;
#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
pub use twin_canvas::TwinCanvas;

#[cfg(all(
    target_arch = "wasm32",
    target_os = "unknown",
    not(any(feature = "webgpu", feature = "webgl2"))
))]
compile_error!("enable the webgpu or webgl2 feature for the browser renderer");

#[cfg(all(target_arch = "wasm32", target_os = "unknown", feature = "demo"))]
mod demo {
    use std::cell::Cell;

    use bevy::{prelude::*, window::WindowPlugin};
    use digitaltwin_protocol::decode_scene_snapshot;
    use digitaltwin_scene::Scene;
    use wasm_bindgen::{JsCast, prelude::*};

    thread_local! {
        static STARTED: Cell<bool> = const { Cell::new(false) };
    }

    /// Reports whether this build uses WebGPU.
    #[wasm_bindgen]
    pub fn uses_webgpu() -> bool {
        cfg!(feature = "webgpu")
    }

    /// Starts the example scene on a canvas matched by the given CSS selector.
    ///
    /// Call on the main browser thread. The canvas fills its container.
    ///
    /// # Errors
    ///
    /// Returns a JavaScript error if the selector does not match a canvas or if
    /// the renderer has already been started in this page.
    #[wasm_bindgen]
    pub fn start(canvas_selector: &str) -> Result<(), JsValue> {
        start_from_flatbuffers(
            canvas_selector,
            include_bytes!("../../../web/demo_scene.dtscene"),
        )
    }

    /// Starts the renderer from a FlatBuffers scene snapshot.
    ///
    /// Call on the main browser thread with a `DTSC` buffer and a Canvas selector.
    ///
    /// # Errors
    ///
    /// Returns a JavaScript error for invalid scene bytes, an invalid Canvas
    /// selector or a renderer that has already been started in this page.
    #[wasm_bindgen]
    pub fn start_from_flatbuffers(canvas_selector: &str, bytes: &[u8]) -> Result<(), JsValue> {
        let scene =
            decode_scene_snapshot(bytes).map_err(|error| JsValue::from_str(&error.to_string()))?;
        start_scene(canvas_selector, scene)
    }

    fn start_scene(canvas_selector: &str, scene: Scene) -> Result<(), JsValue> {
        let document = web_sys::window()
            .and_then(|window| window.document())
            .ok_or_else(|| JsValue::from_str("browser document is unavailable"))?;
        let canvas = document.query_selector(canvas_selector)?;
        if !canvas.is_some_and(|element| element.is_instance_of::<web_sys::HtmlCanvasElement>()) {
            return Err(JsValue::from_str("selector must match a canvas element"));
        }

        if STARTED.with(|started| started.replace(true)) {
            return Err(JsValue::from_str("renderer has already started"));
        }

        let mut app = App::new();
        app.add_plugins(DefaultPlugins.set(WindowPlugin {
            primary_window: Some(Window {
                canvas: Some(canvas_selector.into()),
                fit_canvas_to_parent: true,
                ..default()
            }),
            ..default()
        }));
        digitaltwin_render::add_scene(&mut app, scene);
        app.run();
        Ok(())
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown", feature = "demo"))]
pub use demo::{start, start_from_flatbuffers, uses_webgpu};
